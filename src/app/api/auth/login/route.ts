import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import {
  SESSION_COOKIE,
  createSessionToken,
  getSessionCookieOptions,
} from "@/lib/auth";
import {
  LOGIN_RATE_LIMIT,
  clearRateLimit,
  isRateLimited,
  recordRateLimitHit,
} from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      req.headers.get("x-real-ip") ??
      "unknown";

    // ── Parse body ───────────────────────────────────────────────────────────
    let body: { email?: string; password?: string };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const { email, password } = body;

    if (!email || typeof email !== "string" || !password || typeof password !== "string") {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400 }
      );
    }

    const userAgent = req.headers.get("user-agent") ?? undefined;
    const normalizedEmail = email.trim().toLowerCase();
    const rateLimitKey = `login:${ip}:${normalizedEmail}`;

    // ── Rate limiting (failed attempts only, scoped per IP + email) ─────────
    const rateLimit = isRateLimited(rateLimitKey, LOGIN_RATE_LIMIT);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error:
            "Too many failed login attempts. Please wait 15 minutes before trying again.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(
              Math.ceil((rateLimit.resetAt.getTime() - Date.now()) / 1000)
            ),
          },
        }
      );
    }

    // ── Look up user ─────────────────────────────────────────────────────────
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        name: true,
        passwordHash: true,
        isActive: true,
        mustChangePassword: true,
        lastLoginAt: true,
        deletedAt: true,
        roles: {
          select: {
            role: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    });

    const isEligibleUser = user !== null && user.isActive && user.deletedAt === null;

    // Constant-time comparison to prevent timing attacks
    const passwordValid = isEligibleUser
      ? await verifyPassword(user.passwordHash, password)
      : false;

    // Log attempt non-fatally (never block login flow on telemetry failure)
    try {
      await prisma.loginAttempt.create({
        data: {
          userId: user?.id ?? null,
          email: normalizedEmail,
          ipAddress: ip,
          userAgent,
          success: isEligibleUser && passwordValid,
        },
      });
    } catch (attemptErr) {
      console.error("POST /api/auth/login loginAttempt logging warning:", attemptErr);
    }

    // Generic error message to avoid user enumeration
    if (!isEligibleUser || !passwordValid) {
      recordRateLimitHit(rateLimitKey, LOGIN_RATE_LIMIT);
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401 }
      );
    }

    clearRateLimit(rateLimitKey);

    const roles = user.roles.map((ur: { role: { name: string } }) => ur.role.name);

    // ── First-time login / Temporary password check ───────────────────────────
    // If the user has never completed a login (lastLoginAt is null) or mustChangePassword flag is set:
    const isFirstLogin = user.lastLoginAt === null || user.mustChangePassword === true;

    if (isFirstLogin) {
      return NextResponse.json({
        ok: true,
        mustChangePassword: true,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          roles,
        },
        message: "Temporary password detected. Please set a new permanent password to continue.",
      });
    }

    // ── Create session ───────────────────────────────────────────────────────
    const { token, expiresAt } = await createSessionToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      roles,
    });

    // Update last login timestamp
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
      select: { id: true },
    });

    // Audit log (non-fatal if telemetry table insert encounters transient issue)
    try {
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: "LOGIN",
          resource: "auth",
          ipAddress: ip,
          userAgent,
          details: { roles },
        },
      });
    } catch (auditErr) {
      console.error("POST /api/auth/login auditLog warning:", auditErr);
    }

    // Attach cookie directly to response with protocol-aware Secure flag
    const response = NextResponse.json({
      ok: true,
      user: { id: user.id, email: user.email, name: user.name, roles },
      expiresAt: expiresAt.toISOString(),
    });
    response.cookies.set(SESSION_COOKIE, token, getSessionCookieOptions(req));
    return response;
  } catch (err: any) {
    const rawMsg = String(err?.message || "");
    const sanitizedDetail = rawMsg
      .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 260);
    const prismaCode = String(err?.code || "");
    let errorCode = "AUTH_INTERNAL_ERROR";
    if (rawMsg.includes("JWT_SECRET")) {
      errorCode = "JWT_SECRET_INVALID";
    } else if (
      rawMsg.includes("Environment variable not found: DATABASE_URL") ||
      rawMsg.includes("the URL must start with the protocol")
    ) {
      errorCode = "DATABASE_URL_MISSING";
    } else if (
      rawMsg.includes("could not locate the Query Engine") ||
      rawMsg.includes("libquery_engine") ||
      rawMsg.includes("query_engine") ||
      rawMsg.includes("ENOENT")
    ) {
      errorCode = "PRISMA_ENGINE_NOT_FOUND";
    } else if (
      prismaCode === "P1001" ||
      prismaCode === "P1002" ||
      prismaCode === "P1017" ||
      rawMsg.includes("Can't reach database") ||
      rawMsg.includes("ECONNREFUSED") ||
      rawMsg.includes("ETIMEDOUT") ||
      rawMsg.includes("channel_binding") ||
      rawMsg.includes("SSL")
    ) {
      errorCode = "DATABASE_UNREACHABLE";
    } else if (
      prismaCode === "P2021" ||
      prismaCode === "P2022" ||
      rawMsg.includes("does not exist")
    ) {
      errorCode = "DATABASE_SCHEMA_MISMATCH";
    } else if (prismaCode.startsWith("P") || rawMsg.toLowerCase().includes("prisma")) {
      errorCode = "PRISMA_ENGINE_ERROR";
    }
    console.error(`POST /api/auth/login error [${errorCode}]:`, err);
    return NextResponse.json(
      {
        error: "Unable to sign in right now. Please try again shortly.",
        code: errorCode,
        ...(prismaCode ? { prismaCode } : {}),
        ...(sanitizedDetail ? { detail: sanitizedDetail } : {}),
      },
      { status: 500 }
    );
  }
}
