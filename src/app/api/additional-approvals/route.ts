import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { Decimal, roundFinancial } from "@/lib/financial";
import {
  buildAdditionalApprovalVisibilityWhere,
  serializeAdditionalCostApproval,
} from "@/lib/additional-approval-helpers";

// GET /api/additional-approvals
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "additionalApprovals", "view");
  if (!canView) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to view Additional Approvals." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const sp = req.nextUrl.searchParams;
    const search = (sp.get("search") || "").trim();
    const statusFilter = (sp.get("status") || "").trim().toUpperCase();
    const jobIdFilter = (sp.get("jobId") || "").trim();
    const employeeIdFilter = (sp.get("employeeId") || "").trim();
    const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(sp.get("limit") || "20", 10) || 20));

    const { where: scopeWhere, scope } = await buildAdditionalApprovalVisibilityWhere(session);
    const andClauses: Record<string, any>[] = [scopeWhere];

    if (jobIdFilter) andClauses.push({ jobId: jobIdFilter });
    if (employeeIdFilter) andClauses.push({ employeeId: employeeIdFilter });
    if (statusFilter && statusFilter !== "ALL") {
      andClauses.push({ status: statusFilter });
    }
    if (search) {
      andClauses.push({
        OR: [
          { requestNumber: { contains: search, mode: "insensitive" } },
          { componentName: { contains: search, mode: "insensitive" } },
          { job: { jobCode: { contains: search, mode: "insensitive" } } },
          { job: { name: { contains: search, mode: "insensitive" } } },
          { iou: { iouNumber: { contains: search, mode: "insensitive" } } },
          { settlement: { settlementNumber: { contains: search, mode: "insensitive" } } },
          { employee: { name: { contains: search, mode: "insensitive" } } },
        ],
      });
    }

    const where = andClauses.length > 0 ? { AND: andClauses } : {};

    const [totalItems, items, allVisible] = await Promise.all([
      db.additionalCostApproval.count({ where }),
      db.additionalCostApproval.findMany({
        where,
        orderBy: [{ createdAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          job: { select: { id: true, jobCode: true, name: true, clientName: true } },
          iou: { select: { id: true, iouNumber: true, amountApproved: true } },
          settlement: { select: { id: true, settlementNumber: true, status: true } },
          settlementExpenseItem: {
            select: {
              id: true,
              description: true,
              expenseDate: true,
              vendorName: true,
              receiptNumber: true,
              attachments: { where: { deletedAt: null } },
            },
          },
          employee: { select: { id: true, name: true, email: true } },
          decidedBy: { select: { id: true, name: true, email: true } },
        },
      }),
      db.additionalCostApproval.findMany({
        where: scopeWhere,
        select: {
          status: true,
          additionalAmountRequested: true,
          approvedAdditionalAmount: true,
          rejectedAdditionalAmount: true,
        },
      }),
    ]);

    let pendingCount = 0;
    let pendingAmount = new Decimal(0);
    let approvedTotal = new Decimal(0);
    let rejectedTotal = new Decimal(0);

    for (const r of allVisible) {
      if (r.status === "PENDING") {
        pendingCount++;
        pendingAmount = pendingAmount.plus(roundFinancial(r.additionalAmountRequested, 2));
      }
      if (r.status === "APPROVED" || r.status === "PARTIALLY_APPROVED") {
        approvedTotal = approvedTotal.plus(roundFinancial(r.approvedAdditionalAmount, 2));
      }
      if (r.status === "REJECTED" || r.status === "PARTIALLY_APPROVED") {
        rejectedTotal = rejectedTotal.plus(roundFinancial(r.rejectedAdditionalAmount, 2));
      }
    }

    return NextResponse.json({
      success: true,
      data: items.map(serializeAdditionalCostApproval),
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary: {
        totalCount: allVisible.length,
        pendingCount,
        pendingAmount: roundFinancial(pendingAmount, 2).toNumber(),
        approvedAdditionalTotal: roundFinancial(approvedTotal, 2).toNumber(),
        rejectedAdditionalTotal: roundFinancial(rejectedTotal, 2).toNumber(),
      },
      meta: { scope },
    });
  } catch (err: any) {
    console.error("GET /api/additional-approvals error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load additional cost approvals." },
      { status: 500 }
    );
  }
}
