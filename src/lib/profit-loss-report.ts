import { prisma } from "@/lib/prisma";
import { Decimal, roundFinancial } from "@/lib/financial";
import { checkSessionPermission } from "@/lib/permissions";
import { buildRecordVisibilityFilter } from "@/lib/data-visibility";
import { computeJobFinancialAnalysis } from "@/lib/job-financial-analysis";
import { getDbSchemaCapabilities } from "@/lib/db-schema-compat";

export interface ProfitLossFilterParams {
  search?: string;
  status?: string; // financial status filter
  jobStatus?: string; // job approval/workflow status filter
  jobId?: string;
  clientName?: string;
  dateFrom?: string;
  dateTo?: string;
  createdBy?: string;
}

export interface ProfitLossReportResult {
  rows: Array<{
    jobId: string;
    jobCode: string;
    jobName: string;
    clientName: string;
    status: string;
    jobDate: string;
    approvedJobValue: number;
    originalEstimatedCost: number;
    totalSupplierCost: number;
    additionalExpenses: number;
    iouExpenses: number;
    otherCosts: number;
    totalActualCost: number;
    costDifference: number;
    costSaving: number;
    costOverrun: number;
    grossProfit: number;
    profitMargin: number | null;
    financialStatus: "High Margin" | "Healthy" | "Low Margin" | "Over Budget" | "N/A";
    supplierInvoicesCount: number;
    additionalExpensesCount: number;
    iouExpensesCount: number;
    approvedOverrunAdditionalCost: number;
    pendingOverrunAdditionalCost: number;
    rejectedOverrunAdditionalCost: number;
    supplierPaidAmount: number;
    supplierOutstandingBalance: number;
    createdById?: string | null;
    createdByName: string;
    createdAt: string;
    invoiceBreakdown: Array<{
      invoiceNumber: string;
      supplierName: string;
      invoiceDate: string;
      dueDate: string | null;
      totalAmount: number;
      paidAmount: number;
      outstandingBalance: number;
      paymentStatus: string;
    }>;
    additionalExpensesBreakdown: Array<{
      expenseDate: string;
      category: string;
      description: string;
      payee: string;
      paymentReference: string;
      amount: number;
    }>;
    iouExpensesBreakdown: Array<{
      expenseDate: string;
      iouNumber: string;
      settlementNumber: string;
      employeeName: string;
      componentName: string;
      isUnbudgeted: boolean;
      description: string;
      vendorName: string;
      receiptNumber: string;
      amount: number;
    }>;
  }>;
  summary: {
    totalJobsCount: number;
    totalApprovedValue: number;
    totalOriginalEstimatedCost: number;
    totalSupplierCost: number;
    totalAdditionalExpenses: number;
    totalIouExpenses: number;
    totalApprovedOverrunAdditionalCost: number;
    totalPendingOverrunAdditionalCost: number;
    totalRejectedOverrunAdditionalCost: number;
    totalActualCost: number;
    totalCostDifference: number;
    totalCostSaving: number;
    totalCostOverrun: number;
    totalGrossProfit: number;
    averageProfitMargin: number | null;
    totalSupplierPaid: number;
    totalSupplierOutstanding: number;
    profitableJobsCount: number;
    overBudgetJobsCount: number;
  };
  filtersMeta: {
    clients: string[];
    jobs: Array<{ id: string; jobCode: string; name: string }>;
    statusCounts: {
      all: number;
      highMargin: number;
      healthy: number;
      lowMargin: number;
      overBudget: number;
      na: number;
    };
  };
  permissions: {
    canViewOriginalCosts: boolean;
    canViewActualSupplierCosts: boolean;
    canExport: boolean;
  };
}

export async function generateProfitLossReport(
  session: { userId?: string; roles?: string[]; email?: string },
  filters: ProfitLossFilterParams
): Promise<ProfitLossReportResult> {
  const [
    canViewOriginalCosts,
    canViewActualSupplierCosts,
    canExportPl,
    canDownloadPl,
  ] = await Promise.all([
    checkSessionPermission(session, "jobs", "viewOriginalCosts"),
    checkSessionPermission(session, "jobs", "viewActualSupplierCosts"),
    checkSessionPermission(session, "profitLoss", "export"),
    checkSessionPermission(session, "profitLoss", "download"),
  ]);

  const { filter: visibilityFilter, authorizedIds } =
    await buildRecordVisibilityFilter(session, "profitLoss", "submittedById");

  const baseWhere: any = {
    deletedAt: null,
  };

  if (filters.createdBy && filters.createdBy !== "all") {
    if (!authorizedIds || authorizedIds.includes(filters.createdBy)) {
      baseWhere.submittedById = filters.createdBy;
    } else {
      baseWhere.submittedById = "__FORBIDDEN_SCOPE__";
    }
  } else {
    if (visibilityFilter.submittedById) {
      baseWhere.submittedById = visibilityFilter.submittedById;
    } else if (visibilityFilter.OR) {
      baseWhere.OR = visibilityFilter.OR;
    }
  }

  // Fetch scoped jobs list cleanly for dropdown filter metadata first
  const scopedJobRefs = await (prisma.job as any).findMany({
    where: baseWhere,
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      jobCode: true,
      name: true,
      clientName: true,
    },
  });

  const clientsSet = new Set<string>();
  const jobsFilterList: Array<{ id: string; jobCode: string; name: string }> = [];
  for (const r of scopedJobRefs) {
    if (r.clientName && String(r.clientName).trim()) {
      clientsSet.add(String(r.clientName).trim());
    }
    jobsFilterList.push({
      id: r.id,
      jobCode: r.jobCode || "NO-CODE",
      name: r.name,
    });
  }

  const queryWhere: any = { ...baseWhere };

  if (filters.jobId && filters.jobId !== "all") {
    queryWhere.id = filters.jobId;
  }

  if (filters.clientName && filters.clientName !== "all") {
    queryWhere.clientName = {
      contains: filters.clientName,
      mode: "insensitive",
    };
  }

  if (filters.jobStatus && filters.jobStatus !== "all") {
    const s = filters.jobStatus.toUpperCase();
    if (s === "APPROVED") {
      queryWhere.status = { in: ["APPROVED", "Approved", "ACTIVE", "Active", "INVOICE_GENERATED", "Invoiced"] };
    } else if (s === "PENDING" || s === "PENDING_APPROVAL") {
      queryWhere.status = { in: ["PENDING_APPROVAL", "Pending Approval", "Pending", "In Review"] };
    } else if (s === "REJECTED") {
      queryWhere.status = { in: ["REJECTED", "Rejected"] };
    } else if (s === "DRAFT") {
      queryWhere.status = { in: ["DRAFT", "Draft"] };
    } else {
      queryWhere.status = filters.jobStatus;
    }
  }

  if (filters.dateFrom || filters.dateTo) {
    queryWhere.date = {
      ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
      ...(filters.dateTo ? { lte: filters.dateTo } : {}),
    };
  }

  if (filters.search && filters.search.trim()) {
    const term = filters.search.trim();
    const searchConditions = [
      { jobCode: { contains: term, mode: "insensitive" } },
      { name: { contains: term, mode: "insensitive" } },
      { clientName: { contains: term, mode: "insensitive" } },
    ];
    if (queryWhere.OR) {
      queryWhere.AND = [{ OR: queryWhere.OR }, { OR: searchConditions }];
      delete queryWhere.OR;
    } else {
      queryWhere.OR = searchConditions;
    }
  }

  const jobs = await (prisma.job as any).findMany({
    where: queryWhere,
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      jobCode: true,
      name: true,
      date: true,
      commencingDate: true,
      clientName: true,
      status: true,
      grandTotal: true,
      totalCost: true,
      createdAt: true,
      submittedById: true,
      submittedBy: { select: { id: true, name: true, email: true } },
      costItems: {
        select: {
          id: true,
          totalCost: true,
          quantity: true,
          rate: true,
          description: true,
          categoryId: true,
          itemNumber: true,
          rcNrc: true,
        },
      },
      supplierInvoices: {
        where: {
          deletedAt: null,
          status: { not: "CANCELLED" },
        },
        orderBy: { invoiceDate: "desc" },
        select: {
          id: true,
          invoiceNumber: true,
          invoiceDate: true,
          paymentDueDate: true,
          totalAmount: true,
          paidAmount: true,
          paymentStatus: true,
          status: true,
          deletedAt: true,
          supplier: { select: { id: true, name: true } },
          payments: {
            where: { status: "SUCCESS" },
            select: { id: true, amount: true, status: true },
          },
        },
      },
    },
  });

  // Fetch active Additional Job Expenses and Approved IOU Settlement Expenses in parallel
  const jobIds = jobs.map((j: any) => j.id);
  const expensesByJob = new Map<string, any[]>();
  const iouExpensesByJob = new Map<string, any[]>();
  const overrunApprovalsByJob = new Map<string, any[]>();
  if (jobIds.length > 0) {
    const caps = await getDbSchemaCapabilities(prisma);
    const [expenseRows, iouExpenseRows, overrunRows] = await Promise.all([
      (prisma as any).jobAdditionalExpense
        ? (prisma as any).jobAdditionalExpense.findMany({
            where: {
              jobId: { in: jobIds },
              status: "ACTIVE",
              linkedSupplierInvoiceId: null,
            },
            orderBy: { expenseDate: "desc" },
            include: {
              supplier: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
      (prisma as any).iouSettlementExpenseItem
        ? (prisma as any).iouSettlementExpenseItem.findMany({
            where: {
              jobId: { in: jobIds },
              status: "ACTIVE",
              ...(caps.hasItemLevelApprovals ? { approvalStatus: "APPROVED" } : {}),
              settlement: {
                deletedAt: null,
                status: caps.hasItemLevelApprovals
                  ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
                  : "APPROVED",
              },
            },
            orderBy: { expenseDate: "desc" },
            select: {
              id: true,
              settlementId: true,
              jobId: true,
              jobCostItemId: true,
              isUnbudgeted: true,
              componentName: true,
              expenseClassification: true,
              description: true,
              expenseDate: true,
              amount: true,
              status: true,
              ...(caps.hasItemLevelApprovals ? { approvalStatus: true } : {}),
              settlement: {
                select: {
                  id: true,
                  settlementNumber: true,
                  status: true,
                  deletedAt: true,
                  iouId: true,
                  iou: { select: { iouNumber: true } },
                  employee: { select: { name: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
      (prisma as any).additionalCostApproval
        ? (prisma as any).additionalCostApproval.findMany({
            where: { jobId: { in: jobIds } },
            select: {
              jobId: true,
              status: true,
              additionalAmountRequested: true,
              approvedAdditionalAmount: true,
              rejectedAdditionalAmount: true,
            },
          })
        : Promise.resolve([]),
    ]);

    for (const exp of expenseRows) {
      const list = expensesByJob.get(exp.jobId) || [];
      list.push(exp);
      expensesByJob.set(exp.jobId, list);
    }
    for (const iExp of iouExpenseRows) {
      const list = iouExpensesByJob.get(iExp.jobId) || [];
      list.push(iExp);
      iouExpensesByJob.set(iExp.jobId, list);
    }
    for (const ovRow of overrunRows) {
      const list = overrunApprovalsByJob.get(ovRow.jobId) || [];
      list.push(ovRow);
      overrunApprovalsByJob.set(ovRow.jobId, list);
    }
  }

  const allComputed = jobs.map((job: any) => {
    const jobExpenses = expensesByJob.get(job.id) || [];
    const jobIouExpenses = iouExpensesByJob.get(job.id) || [];
    const approvedRev =
      job.grandTotal && Number(job.grandTotal) > 0
        ? job.grandTotal
        : job.totalCost || 0;

    const analysis = computeJobFinancialAnalysis({
      approvedJobRevenue: approvedRev,
      fallbackTotalCost: job.totalCost || 0,
      costItems: job.costItems || [],
      supplierInvoices: job.supplierInvoices || [],
      additionalExpenses: jobExpenses,
      iouSettlementExpenses: jobIouExpenses,
    });

    const ov = analysis.overview;

    const invoiceBreakdown = canViewActualSupplierCosts
      ? (job.supplierInvoices || []).map((inv: any) => {
          const totalAmt = roundFinancial(inv.totalAmount, 2);
          const paidAmt = (inv.payments || []).reduce(
            (s: Decimal, p: any) => s.plus(roundFinancial(p.amount, 2)),
            new Decimal(0)
          );
          const outAmt = Decimal.max(new Decimal(0), totalAmt.minus(paidAmt));
          return {
            invoiceNumber: inv.invoiceNumber,
            supplierName: inv.supplier?.name || "Supplier",
            invoiceDate: inv.invoiceDate
              ? new Date(inv.invoiceDate).toISOString().split("T")[0]
              : "",
            dueDate: inv.paymentDueDate
              ? new Date(inv.paymentDueDate).toISOString().split("T")[0]
              : null,
            totalAmount: totalAmt.toNumber(),
            paidAmount: roundFinancial(paidAmt, 2).toNumber(),
            outstandingBalance: roundFinancial(outAmt, 2).toNumber(),
            paymentStatus: inv.paymentStatus || "UNPAID",
          };
        })
      : [];

    const additionalExpensesBreakdown = jobExpenses.map((e: any) => ({
      expenseDate: e.expenseDate
        ? new Date(e.expenseDate).toISOString().split("T")[0]
        : "",
      category: e.category,
      description: e.description,
      payee: e.supplier?.name || e.payeeName || "—",
      paymentReference: e.paymentReference || "—",
      amount: roundFinancial(e.amount, 2).toNumber(),
    }));

    const iouExpensesBreakdown = jobIouExpenses.map((ie: any) => ({
      expenseDate: ie.expenseDate
        ? new Date(ie.expenseDate).toISOString().split("T")[0]
        : "",
      iouNumber: ie.settlement?.iou?.iouNumber || "—",
      settlementNumber: ie.settlement?.settlementNumber || "—",
      employeeName: ie.settlement?.employee?.name || "Employee",
      componentName: ie.componentName || "—",
      isUnbudgeted: Boolean(ie.isUnbudgeted),
      description: ie.description,
      vendorName: ie.vendorName || "—",
      receiptNumber: ie.receiptNumber || "—",
      amount: roundFinancial(ie.amount, 2).toNumber(),
    }));

    return {
      jobId: job.id,
      jobCode: job.jobCode || "NO-CODE",
      jobName: job.name,
      clientName: job.clientName || "Valued Client",
      status: job.status,
      jobDate: job.date || "",
      approvedJobValue: ov.approvedJobValue,
      originalEstimatedCost: canViewOriginalCosts
        ? ov.originalEstimatedJobCost
        : 0,
      totalSupplierCost: canViewActualSupplierCosts ? ov.totalSupplierCost : 0,
      additionalExpenses: ov.additionalExpensesTotal,
      iouExpenses: ov.iouExpensesTotal,
      otherCosts: ov.additionalExpensesTotal,
      totalActualCost: ov.totalActualCost,
      costDifference:
        canViewOriginalCosts && canViewActualSupplierCosts
          ? ov.costDifference
          : 0,
      costSaving:
        canViewOriginalCosts && canViewActualSupplierCosts ? ov.costSaving : 0,
      costOverrun:
        canViewOriginalCosts && canViewActualSupplierCosts ? ov.costOverrun : 0,
      grossProfit: ov.grossProfit,
      profitMargin: ov.profitMargin,
      financialStatus: ov.financialStatus,
      supplierInvoicesCount: ov.supplierInvoicesCount,
      additionalExpensesCount: ov.additionalExpensesCount,
      iouExpensesCount: ov.iouExpensesCount,
      approvedOverrunAdditionalCost: roundFinancial(
        (overrunApprovalsByJob.get(job.id) || []).reduce(
          (s: Decimal, row: any) =>
            ["APPROVED", "PARTIALLY_APPROVED"].includes(row.status)
              ? s.plus(roundFinancial(row.approvedAdditionalAmount || 0, 2))
              : s,
          new Decimal(0)
        ),
        2
      ).toNumber(),
      pendingOverrunAdditionalCost: roundFinancial(
        (overrunApprovalsByJob.get(job.id) || []).reduce(
          (s: Decimal, row: any) =>
            row.status === "PENDING"
              ? s.plus(roundFinancial(row.additionalAmountRequested || 0, 2))
              : s,
          new Decimal(0)
        ),
        2
      ).toNumber(),
      rejectedOverrunAdditionalCost: roundFinancial(
        (overrunApprovalsByJob.get(job.id) || []).reduce(
          (s: Decimal, row: any) =>
            ["REJECTED", "PARTIALLY_APPROVED"].includes(row.status)
              ? s.plus(roundFinancial(row.rejectedAdditionalAmount || 0, 2))
              : s,
          new Decimal(0)
        ),
        2
      ).toNumber(),
      supplierPaidAmount: canViewActualSupplierCosts ? ov.supplierPaidAmount : 0,
      supplierOutstandingBalance: canViewActualSupplierCosts
        ? ov.supplierOutstandingBalance
        : 0,
      createdById: job.submittedById,
      createdByName: job.submittedBy?.name || "System Admin",
      createdAt: job.createdAt
        ? new Date(job.createdAt).toISOString().split("T")[0]
        : "",
      invoiceBreakdown,
      additionalExpensesBreakdown,
      iouExpensesBreakdown,
    };
  });

  // Compute financial status counts across the matched job filters before financial-status pill filtering
  const statusCounts = {
    all: allComputed.length,
    highMargin: allComputed.filter((r: any) => r.financialStatus === "High Margin").length,
    healthy: allComputed.filter((r: any) => r.financialStatus === "Healthy").length,
    lowMargin: allComputed.filter((r: any) => r.financialStatus === "Low Margin").length,
    overBudget: allComputed.filter((r: any) => r.financialStatus === "Over Budget").length,
    na: allComputed.filter((r: any) => r.financialStatus === "N/A").length,
  };

  // Apply financial status filter if specified (normalizes spaces & "/" so both "n_a" and "n/a" work)
  const statusNorm = (filters.status || "all")
    .toLowerCase()
    .replace(/[\s/]+/g, "_");
  const filteredRows =
    statusNorm === "all"
      ? allComputed
      : allComputed.filter(
          (r: any) =>
            r.financialStatus.toLowerCase().replace(/[\s/]+/g, "_") ===
            statusNorm
        );

  // Compute summary strictly across the returned `filteredRows`
  let totalApproved = new Decimal(0);
  let totalOrigEst = new Decimal(0);
  let totalSupCost = new Decimal(0);
  let totalAddlExp = new Decimal(0);
  let totalIouExp = new Decimal(0);
  let totalApprovedOverrun = new Decimal(0);
  let totalPendingOverrun = new Decimal(0);
  let totalRejectedOverrun = new Decimal(0);
  let totalActual = new Decimal(0);
  let totalPaid = new Decimal(0);
  let totalOutstanding = new Decimal(0);
  let profitableJobsCount = 0;
  let overBudgetJobsCount = 0;

  for (const r of filteredRows) {
    totalApproved = totalApproved.plus(r.approvedJobValue || 0);
    totalOrigEst = totalOrigEst.plus(r.originalEstimatedCost || 0);
    totalSupCost = totalSupCost.plus(r.totalSupplierCost || 0);
    totalAddlExp = totalAddlExp.plus(r.additionalExpenses || 0);
    totalIouExp = totalIouExp.plus(r.iouExpenses || 0);
    totalApprovedOverrun = totalApprovedOverrun.plus(r.approvedOverrunAdditionalCost || 0);
    totalPendingOverrun = totalPendingOverrun.plus(r.pendingOverrunAdditionalCost || 0);
    totalRejectedOverrun = totalRejectedOverrun.plus(r.rejectedOverrunAdditionalCost || 0);
    totalActual = totalActual.plus(r.totalActualCost || 0);
    totalPaid = totalPaid.plus(r.supplierPaidAmount || 0);
    totalOutstanding = totalOutstanding.plus(r.supplierOutstandingBalance || 0);

    if (r.financialStatus === "Over Budget") {
      overBudgetJobsCount++;
    } else if (r.financialStatus !== "N/A") {
      profitableJobsCount++;
    }
  }

  const totalDirectCost = roundFinancial(totalSupCost.plus(totalIouExp), 2);
  const totalCostDifference =
    canViewOriginalCosts && canViewActualSupplierCosts
      ? roundFinancial(totalOrigEst.minus(totalDirectCost), 2)
      : new Decimal(0);
  const totalCostSaving = totalCostDifference.gt(0)
    ? totalCostDifference
    : new Decimal(0);
  const totalCostOverrun = totalCostDifference.lt(0)
    ? roundFinancial(totalDirectCost.minus(totalOrigEst), 2)
    : new Decimal(0);

  const totalGrossProfit = roundFinancial(
    totalApproved.minus(totalActual),
    2
  );
  const averageProfitMargin = totalApproved.gt(0)
    ? Number(
        roundFinancial(
          totalGrossProfit.div(totalApproved).mul(100),
          2
        ).toFixed(2)
      )
    : null;

  return {
    rows: filteredRows,
    summary: {
      totalJobsCount: filteredRows.length,
      totalApprovedValue: roundFinancial(totalApproved, 2).toNumber(),
      totalOriginalEstimatedCost: roundFinancial(totalOrigEst, 2).toNumber(),
      totalSupplierCost: roundFinancial(totalSupCost, 2).toNumber(),
      totalAdditionalExpenses: roundFinancial(totalAddlExp, 2).toNumber(),
      totalIouExpenses: roundFinancial(totalIouExp, 2).toNumber(),
      totalApprovedOverrunAdditionalCost: roundFinancial(totalApprovedOverrun, 2).toNumber(),
      totalPendingOverrunAdditionalCost: roundFinancial(totalPendingOverrun, 2).toNumber(),
      totalRejectedOverrunAdditionalCost: roundFinancial(totalRejectedOverrun, 2).toNumber(),
      totalActualCost: roundFinancial(totalActual, 2).toNumber(),
      totalCostDifference: totalCostDifference.toNumber(),
      totalCostSaving: totalCostSaving.toNumber(),
      totalCostOverrun: totalCostOverrun.toNumber(),
      totalGrossProfit: totalGrossProfit.toNumber(),
      averageProfitMargin,
      totalSupplierPaid: roundFinancial(totalPaid, 2).toNumber(),
      totalSupplierOutstanding: roundFinancial(totalOutstanding, 2).toNumber(),
      profitableJobsCount,
      overBudgetJobsCount,
    },
    filtersMeta: {
      clients: Array.from(clientsSet).sort((a, b) => a.localeCompare(b)),
      jobs: jobsFilterList,
      statusCounts,
    },
    permissions: {
      canViewOriginalCosts,
      canViewActualSupplierCosts,
      canExport: canExportPl || canDownloadPl,
    },
  };
}
