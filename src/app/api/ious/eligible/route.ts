import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { IOU_SETTLEABLE_STATUSES } from "@/lib/iou-calculations";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";
import {
  buildIouVisibilityWhere,
  getJobCostItemsWithSettlementStatus,
  serializeIou,
} from "@/lib/iou-helpers";

// GET /api/ious/eligible?iouId=...&excludeSettlementId=...
// Lists issued IOUs eligible for settlement. If iouId is provided, also loads the Job's
// cost categories & items with budgeted/invoiced/IOU-settled amounts.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const [canCreateSettlement, canEditSettlement, canViewSettlements] = await Promise.all([
    checkSessionPermission(session, "iouSettlements", "create"),
    checkSessionPermission(session, "iouSettlements", "edit"),
    checkSessionPermission(session, "iouSettlements", "view"),
  ]);

  if (!canCreateSettlement && !canEditSettlement && !canViewSettlements) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Permission required to access eligible IOUs." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const { searchParams } = new URL(req.url);
    const iouId = searchParams.get("iouId")?.trim();
    const excludeSettlementId = searchParams.get("excludeSettlementId")?.trim() || null;

    const { where: visWhere } = await buildIouVisibilityWhere(session);
    // Also allow settlement creators to see IOUs assigned to them or within settlement visibility
    const where: any = {
      deletedAt: null,
      status: { in: [...IOU_SETTLEABLE_STATUSES] },
      amountIssued: { gt: 0 },
      job: { deletedAt: null },
    };
    if (visWhere.OR) {
      where.OR = visWhere.OR;
    } else if (visWhere.id) {
      where.id = visWhere.id;
    }

    const caps = await getDbSchemaCapabilities(db);
    const eligibleIous = await (db.iou as any).findMany({
      where,
      orderBy: [{ iouDate: "desc" }, { createdAt: "desc" }],
      select: buildIouSelect(caps, {
        job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
        requestedBy: { select: { id: true, name: true, email: true } },
        requestedComponents: {
          orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
          include: {
            jobCostCategory: { select: { id: true, name: true } },
            jobCostItem: {
              select: {
                id: true,
                itemNumber: true,
                description: true,
                rcNrc: true,
                quantity: true,
                rate: true,
                totalCost: true,
              },
            },
          },
        },
        settlements: {
          where: { deletedAt: null },
          select: buildIouSettlementSelect(caps, {
            items: {
              where: { status: "ACTIVE" },
              select: buildIouSettlementItemSelect(caps),
            },
            ...(caps.hasEmployeeReimbursementPayments
              ? {
                  employeeReimbursementPayments: {
                    where: { status: "ACTIVE" },
                    select: { id: true, status: true, amount: true },
                  },
                }
              : {}),
          }),
        },
        returns: { where: { status: "RECORDED" }, select: { id: true, status: true, amount: true } },
        reimbursements: { where: { status: "PAID" }, select: { id: true, status: true, amount: true } },
        ...(caps.hasEmployeeReimbursementPayments
          ? {
              employeeReimbursementPayments: {
                where: { status: "ACTIVE" },
                select: { id: true, status: true, amount: true },
              },
            }
          : {}),
      }),
    });

    let selectedJobComponents: any = null;
    if (iouId) {
      const targetIou = eligibleIous.find((i: any) => i.id === iouId);
      if (targetIou) {
        const comp = await getJobCostItemsWithSettlementStatus(
          targetIou.jobId,
          excludeSettlementId,
          db
        );
        if (comp) {
          selectedJobComponents = {
            job: comp.job,
            categories: comp.categories,
          };
        }
      }
    }

    return NextResponse.json({
      success: true,
      data: eligibleIous.map(serializeIou),
      jobComponents: selectedJobComponents,
    });
  } catch (err: any) {
    console.error("GET /api/ious/eligible error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to fetch eligible IOUs." },
      { status: 500 }
    );
  }
}
