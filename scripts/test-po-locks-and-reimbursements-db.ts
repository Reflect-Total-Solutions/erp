import assert from "node:assert/strict";
import { getPrisma } from "../src/lib/prisma";
import { getDbSchemaCapabilities } from "../src/lib/db-schema-compat";
import {
  acquirePoComponentLocksTx,
  getJobCostItemsWithPoBudget,
  releasePoComponentLocksTx,
} from "../src/lib/po-helpers";
import {
  recalculateIouFinancesTx,
  generateNextEmployeeReimbursementPaymentNumberTx,
  resolveSettlementLineApprovedBaselinesTx,
  syncAutoEmployeeReimbursementsOnSettlementApprovalTx,
} from "../src/lib/iou-helpers";
import { syncSettlementAdditionalApprovalsTx } from "../src/lib/additional-approval-helpers";
import { computeJobFinancialAnalysis } from "../src/lib/job-financial-analysis";

async function main() {
  const db = getPrisma();
  const caps = await getDbSchemaCapabilities(db);
  const suffix = Date.now().toString(36);

  let userAdminId: string | null = null;
  let userEmpId: string | null = null;
  let supplierId: string | null = null;
  let jobId: string | null = null;
  let po1Id: string | null = null;
  let po2Id: string | null = null;
  let iouId: string | null = null;
  const extraIouIds: string[] = [];
  let job2Id: string | null = null;

  try {
    console.log("1. Setting up temporary test users, supplier, and approved job...");
    const admin = await db.user.create({
      data: {
        name: `Test Admin ${suffix}`,
        email: `po_admin_${suffix}@test.local`,
        passwordHash: "hash",
        isActive: true,
      },
    });
    const emp = await db.user.create({
      data: {
        name: `Test Employee ${suffix}`,
        email: `po_emp_${suffix}@test.local`,
        passwordHash: "hash",
        isActive: true,
      },
    });
    userAdminId = admin.id;
    userEmpId = emp.id;

    const sup = await db.supplier.create({
      data: {
        code: `SUP-T-${suffix}`,
        name: `Test Supplier ${suffix}`,
        contactPerson: "Contact",
        phone: "0110000000",
        email: "sup@test.local",
        address: "Colombo",
        isActive: true,
      },
    });
    supplierId = sup.id;

    const createdJob = await db.job.create({
      data: {
        jobCode: `JOB-T-${suffix}`,
        name: `Integration Job ${suffix}`,
        date: "2026-12-10",
        clientName: "Test Client",
        status: "APPROVED",
        totalCost: "50000.00",
        grandTotal: "150000.00",
        submittedById: emp.id,
      },
    });
    jobId = createdJob.id;

    const cat = await db.jobCostCategory.create({
      data: {
        jobId: createdJob.id,
        name: "Materials",
        sortOrder: 1,
        subtotal: "50000.00",
      },
    });
    const item = await db.jobCostItem.create({
      data: {
        jobId: createdJob.id,
        categoryId: cat.id,
        itemNumber: 1,
        description: "Steel Beams",
        quantity: "10.0000",
        rate: "5000.00",
        totalCost: "50000.00",
        sortOrder: 1,
      },
    });

    console.log("2. Testing PO Trace component locking, concurrent duplicate blocking, and release on Approve/Reject...");
    const po1 = await db.purchaseOrder.create({
      data: {
        poNumber: `PO-T1-${suffix}`,
        jobId: createdJob.id,
        supplierId: sup.id,
        poDate: new Date("2026-12-10T00:00:00Z"),
        deliverToName: "Reflect",
        deliverToAddress: "803, ONE GALLE FACE TOWER, COLOMBO 01",
        status: "PENDING",
        approvalStatus: "PENDING",
        subTotal: "20000.00",
        totalAfterDiscount: "20000.00",
        totalWithSscl: "20000.00",
        grandTotal: "20000.00",
        createdById: emp.id,
        items: {
          create: {
            rowNumber: 1,
            jobCostCategoryId: cat.id,
            jobCostCategoryName: cat.name,
            jobCostItemId: item.id,
            particular: item.description,
            quantity: "4.0000",
            measure: "Nos",
            unitCost: "5000.00",
            totalAmount: "20000.00",
          },
        },
      },
    });
    po1Id = po1.id;

    await db.$transaction(async (tx) => {
      await acquirePoComponentLocksTx(tx, {
        jobId: createdJob.id,
        purchaseOrderId: po1.id,
        poNumber: po1.poNumber,
        poStatus: "PENDING",
        items: [{ jobCostItemId: item.id, isAdditionalItem: false }],
        actorUserId: emp.id,
      });
    });

    const lockedBudget = await getJobCostItemsWithPoBudget(createdJob.id, null, db);
    const lockedItem = lockedBudget?.itemsById.get(item.id);
    assert.equal(lockedItem?.isLockedByPendingPo, true);
    assert.equal(lockedItem?.componentAvailabilityStatus, "PENDING_PO_TRACE");
    assert.equal(lockedItem?.lockedByPoNumber, po1.poNumber);

    // Attempt second PO Trace on same component while PO-1 is PENDING -> must fail with 409!
    const po2 = await db.purchaseOrder.create({
      data: {
        poNumber: `PO-T2-${suffix}`,
        jobId: createdJob.id,
        supplierId: sup.id,
        poDate: new Date("2026-12-10T00:00:00Z"),
        deliverToName: "Reflect",
        deliverToAddress: "803, ONE GALLE FACE TOWER, COLOMBO 01",
        status: "DRAFT",
        approvalStatus: "DRAFT",
        subTotal: "10000.00",
        totalAfterDiscount: "10000.00",
        totalWithSscl: "10000.00",
        grandTotal: "10000.00",
        createdById: admin.id,
      },
    });
    po2Id = po2.id;

    let conflictBlocked = false;
    try {
      await db.$transaction(async (tx) => {
        await acquirePoComponentLocksTx(tx, {
          jobId: createdJob.id,
          purchaseOrderId: po2.id,
          poNumber: po2.poNumber,
          poStatus: "PENDING",
          items: [{ jobCostItemId: item.id, isAdditionalItem: false }],
          actorUserId: admin.id,
        });
      });
    } catch (err: any) {
      if (err?.status === 409) conflictBlocked = true;
    }
    assert.equal(conflictBlocked, true, "Duplicate active PO Trace submission must be rejected");

    // Approve PO-1 -> component releases and becomes AVAILABLE_AGAIN, preserving PO-1 history!
    await db.$transaction(async (tx) => {
      await tx.purchaseOrder.update({
        where: { id: po1.id },
        data: { status: "APPROVED", approvalStatus: "APPROVED", approvedById: admin.id },
      });
      await releasePoComponentLocksTx(tx, {
        purchaseOrderId: po1.id,
        poNumber: po1.poNumber,
        newPoStatus: "APPROVED",
        actorUserId: admin.id,
      });
    });

    const releasedAfterApprove = await getJobCostItemsWithPoBudget(createdJob.id, null, db);
    const itemAfterApprove = releasedAfterApprove?.itemsById.get(item.id);
    assert.equal(itemAfterApprove?.isLockedByPendingPo, false);
    assert.equal(itemAfterApprove?.componentAvailabilityStatus, "AVAILABLE_AGAIN");
    assert.equal(itemAfterApprove?.priorPoTraceCount, 1);

    // Now lock with PO-2, then reject PO-2 -> component releases again!
    await db.$transaction(async (tx) => {
      await tx.purchaseOrderItem.create({
        data: {
          purchaseOrderId: po2.id,
          rowNumber: 1,
          jobCostItemId: item.id,
          particular: item.description,
          quantity: "2.0000",
          measure: "Nos",
          unitCost: "5000.00",
          totalAmount: "10000.00",
        },
      });
      await tx.purchaseOrder.update({
        where: { id: po2.id },
        data: { status: "PENDING", approvalStatus: "PENDING" },
      });
      await acquirePoComponentLocksTx(tx, {
        jobId: createdJob.id,
        purchaseOrderId: po2.id,
        poNumber: po2.poNumber,
        poStatus: "PENDING",
        items: [{ jobCostItemId: item.id, isAdditionalItem: false }],
        actorUserId: admin.id,
      });
    });

    await db.$transaction(async (tx) => {
      await tx.purchaseOrder.update({
        where: { id: po2.id },
        data: { status: "REJECTED", approvalStatus: "REJECTED", rejectedById: admin.id },
      });
      await releasePoComponentLocksTx(tx, {
        purchaseOrderId: po2.id,
        poNumber: po2.poNumber,
        newPoStatus: "REJECTED",
        actorUserId: admin.id,
      });
    });

    const releasedAfterReject = await getJobCostItemsWithPoBudget(createdJob.id, null, db);
    assert.equal(releasedAfterReject?.itemsById.get(item.id)?.isLockedByPendingPo, false);
    assert.equal(releasedAfterReject?.itemsById.get(item.id)?.priorPoTraceCount, 2);

    console.log("3. Testing IOU Settlement (17k req, 80k advance, 83k expense, 3k personal) + Partial & Reversed Reimbursement Payments...");
    if (!caps.hasIouExt || !caps.hasSettlementExt || !caps.hasItemPaymentSource || !caps.hasEmployeeReimbursementPayments) {
      console.log("   (Skipping migrated-column DB writes: active database has not applied 20261210120000 yet.)");
      return;
    }
    const iou = await db.iou.create({
      data: {
        iouNumber: `IOU-T-${suffix}`,
        jobId: createdJob.id,
        requestedById: emp.id,
        iouDate: new Date("2026-12-10T00:00:00Z"),
        purpose: "Materials purchase with advance override",
        amountRequested: "17000.00",
        amountApproved: "17000.00",
        amountIssued: "80000.00",
        advanceOverrideReason: "Emergency bulk steel order expansion",
        remainingBalance: "80000.00",
        status: "ISSUED",
        createdById: emp.id,
      },
    });
    iouId = iou.id;

    const settlement = await db.iouSettlement.create({
      data: {
        settlementNumber: `SET-T-${suffix}`,
        iouId: iou.id,
        jobId: createdJob.id,
        employeeId: emp.id,
        settlementDate: new Date("2026-12-10T00:00:00Z"),
        status: "APPROVED",
        totalExpenseAmount: "83000.00",
        createdById: emp.id,
        approvedById: admin.id,
        items: {
          create: {
            jobId: createdJob.id,
            rowNumber: 1,
            expenseDate: new Date("2026-12-10T00:00:00Z"),
            isUnbudgeted: true,
            componentName: "Heavy Transport & Steel",
            description: "Paid 80k from advance + 3k personal cash",
            amount: "83000.00",
            paymentSource: "SPLIT",
            companyAdvanceAmount: "80000.00",
            personalMoneyAmount: "3000.00",
            status: "ACTIVE",
            approvalStatus: "APPROVED",
          },
        },
      },
    });

    await db.$transaction(async (tx) => {
      await recalculateIouFinancesTx(iou.id, tx);
    });

    const settledView1 = await db.iouSettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    assert.equal(Number(settledView1.companyAdvanceUtilized), 80000);
    assert.equal(Number(settledView1.employeePersonalContribution), 3000);
    assert.equal(Number(settledView1.employeeReimbursementPayable), 3000);
    assert.equal(settledView1.reimbursementStatus, "PENDING");

    // Partial payment 1,000
    const pay1 = await db.$transaction(async (tx) => {
      const pNo = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
      const p = await tx.employeeReimbursementPayment.create({
        data: {
          paymentNumber: pNo,
          settlementId: settlement.id,
          iouId: iou.id,
          jobId: createdJob.id,
          employeeId: emp.id,
          paymentDate: new Date("2026-12-10T00:00:00Z"),
          amount: "1000.00",
          paymentMethod: "Bank Transfer",
          status: "ACTIVE",
          createdById: admin.id,
        },
      });
      await recalculateIouFinancesTx(iou.id, tx);
      return p;
    });

    const settledView2 = await db.iouSettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    assert.equal(Number(settledView2.reimbursementPaidAmount), 1000);
    assert.equal(Number(settledView2.employeeReimbursementPayable), 2000);
    assert.equal(settledView2.reimbursementStatus, "PARTIALLY_PAID");

    // Remaining payment 2,000 -> PAID
    await db.$transaction(async (tx) => {
      const pNo = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
      await tx.employeeReimbursementPayment.create({
        data: {
          paymentNumber: pNo,
          settlementId: settlement.id,
          iouId: iou.id,
          jobId: createdJob.id,
          employeeId: emp.id,
          paymentDate: new Date("2026-12-10T00:00:00Z"),
          amount: "2000.00",
          paymentMethod: "Cash",
          status: "ACTIVE",
          createdById: admin.id,
        },
      });
      await recalculateIouFinancesTx(iou.id, tx);
    });

    const settledView3 = await db.iouSettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    assert.equal(Number(settledView3.reimbursementPaidAmount), 3000);
    assert.equal(Number(settledView3.employeeReimbursementPayable), 0);
    assert.equal(settledView3.reimbursementStatus, "PAID");

    const iouAfterPay = await db.iou.findUniqueOrThrow({ where: { id: iou.id } });
    assert.equal(iouAfterPay.status, "SETTLED");
    assert.equal(Number(iouAfterPay.reimbursementDue), 0);

    // Reversal of payment 1 -> status reverts cleanly to PARTIALLY_PAID (payable = 1000)
    await db.$transaction(async (tx) => {
      await tx.employeeReimbursementPayment.update({
        where: { id: pay1.id },
        data: { status: "REVERSED", reversedById: admin.id, reversalReason: "Bank transfer bounced" },
      });
      await recalculateIouFinancesTx(iou.id, tx);
    });

    const settledAfterRev = await db.iouSettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    assert.equal(Number(settledAfterRev.employeeReimbursementPayable), 1000);
    assert.equal(settledAfterRev.reimbursementStatus, "PARTIALLY_PAID");

    console.log("4. Testing Auto Employee Reimbursement Scenarios A-E (3k orig, 2.5k approved, 2.7k actual -> 200 on approval)...");
    if (caps.hasEmployeeReimbursements) {
      const autoJob = await db.job.create({
        data: {
          jobCode: `JOB-AUTO-${suffix}`,
          name: `Auto Reimb Test Job ${suffix}`,
          clientName: "Test Client",
          date: "2026-12-14",
          totalCost: "3000.00",
          grandTotal: "3500.00",
          status: "APPROVED",
          submittedById: admin.id,
        },
      });
      job2Id = autoJob.id;
      const autoCat = await db.jobCostCategory.create({
        data: {
          jobId: autoJob.id,
          name: "Materials",
          sortOrder: 1,
          subtotal: "3000.00",
        },
      });
      const compItem = await db.jobCostItem.create({
        data: {
          jobId: autoJob.id,
          categoryId: autoCat.id,
          itemNumber: 1,
          description: "Plywood Sheet",
          rcNrc: "NRC",
          quantity: "1.0000",
          rate: "3000.00",
          totalCost: "3000.00",
        },
      });

      // Scenario A: 3,000 orig comp | 2,800 requested IOU | 2,500 approved IOU | 2,700 actual expense
      const iouA = await db.iou.create({
        data: {
          iouNumber: `IOU-A-${suffix}`,
          jobId: autoJob.id,
          requestedById: emp.id,
          iouDate: new Date("2026-12-14T00:00:00Z"),
          purpose: "Scenario A plywood",
          amountRequested: "2800.00",
          amountApproved: "2500.00",
          amountIssued: "2500.00",
          remainingBalance: "2500.00",
          status: "ISSUED",
          createdById: emp.id,
          requestedComponents: {
            create: {
              jobId: autoJob.id,
              jobCostCategoryId: compItem.categoryId,
              jobCostItemId: compItem.id,
              categoryName: "Materials",
              itemNumber: 1,
              itemDescription: compItem.description,
              estimatedQuantity: "1.0000",
              estimatedRate: "3000.00",
              estimatedTotalCost: "3000.00",
              requestedAmount: "2800.00",
              approvedAmount: "2500.00",
            },
          },
        },
      });
      extraIouIds.push(iouA.id);

      const baseA = await resolveSettlementLineApprovedBaselinesTx(db, {
        iouId: iouA.id,
        items: [{ jobCostItemId: compItem.id, isUnbudgeted: false, amount: 2700 }],
      });
      assert.equal(baseA.lines[0].originalComponentAmount, 3000);
      assert.equal(baseA.lines[0].approvedIouAmount, 2500);
      assert.equal(baseA.lines[0].personalMoneyAmount, 200);

      // Submit Settlement (SUBMITTED) -> must NOT create EmployeeReimbursement yet
      const setA = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-A-${suffix}`,
          iouId: iouA.id,
          jobId: autoJob.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "2700.00",
          createdById: emp.id,
          items: {
            create: {
              jobId: autoJob.id,
              rowNumber: 1,
              expenseDate: new Date("2026-12-14T00:00:00Z"),
              isUnbudgeted: false,
              jobCostCategoryId: compItem.categoryId,
              jobCostCategoryName: "Materials",
              jobCostItemId: compItem.id,
              componentName: compItem.description,
              description: "Bought plywood LKR 2,700",
              amount: "2700.00",
              paymentSource: baseA.lines[0].paymentSource,
              companyAdvanceAmount: baseA.lines[0].companyAdvanceAmount.toFixed(2),
              personalMoneyAmount: baseA.lines[0].personalMoneyAmount.toFixed(2),
              status: "ACTIVE",
            },
          },
        },
      });
      await db.$transaction(async (tx) => {
        await syncSettlementAdditionalApprovalsTx(tx, { settlementId: setA.id, actorUserId: emp.id });
        const preSync = await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: setA.id,
          actorUserId: admin.id,
        });
        assert.equal(preSync.skipped, true);
        assert.equal(preSync.createdCount, 0);
      });
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setA.id } }), 0);

      // Approve Settlement A -> automatically generates LKR 200 EmployeeReimbursement
      await db.$transaction(async (tx) => {
        await tx.iouSettlementExpenseItem.updateMany({
          where: { settlementId: setA.id, status: "ACTIVE" },
          data: { approvalStatus: "APPROVED", approvedById: admin.id, decidedById: admin.id },
        });
        await tx.iouSettlement.update({
          where: { id: setA.id },
          data: { status: "APPROVED", approvedById: admin.id, approvedAt: new Date("2026-12-14T00:00:00Z") },
        });
        const apSync = await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: setA.id,
          actorUserId: admin.id,
          approvalDate: new Date("2026-12-14T00:00:00Z"),
        });
        assert.equal(apSync.createdCount, 1);
        await recalculateIouFinancesTx(iouA.id, tx);
      });

      // Scenario D: Duplicate / Concurrent approval triggers -> MUST remain strictly 1 record
      await Promise.all([
        db.$transaction((tx) =>
          syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
            settlementId: setA.id,
            actorUserId: admin.id,
          })
        ),
        db.$transaction((tx) =>
          syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
            settlementId: setA.id,
            actorUserId: admin.id,
          })
        ),
      ]);
      const erListA = await db.employeeReimbursement.findMany({ where: { settlementId: setA.id } });
      assert.equal(erListA.length, 1);
      const erA = erListA[0];
      assert.equal(Number(erA.originalComponentAmount), 3000);
      assert.equal(Number(erA.requestedIouAmount), 2800);
      assert.equal(Number(erA.approvedIouAmount), 2500);
      assert.equal(Number(erA.actualSettlementExpense), 2700);
      assert.equal(Number(erA.reimbursementAmount), 200);
      assert.equal(Number(erA.paidAmount), 0);
      assert.equal(Number(erA.outstandingBalance), 200);
      assert.equal(erA.paymentStatus, "PENDING");

      // Scenario E: Partial reimbursement payments (100 -> PARTIALLY_PAID -> 100 -> PAID) & zero P&L double-counting
      await db.$transaction(async (tx) => {
        const pNo1 = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
        await tx.employeeReimbursementPayment.create({
          data: {
            paymentNumber: pNo1,
            employeeReimbursementId: erA.id,
            settlementId: setA.id,
            iouId: iouA.id,
            jobId: autoJob.id,
            employeeId: emp.id,
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            amount: "100.00",
            paymentMethod: "Bank Transfer",
            status: "ACTIVE",
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouA.id, tx);
      });
      const erMid = await db.employeeReimbursement.findUniqueOrThrow({ where: { id: erA.id } });
      assert.equal(Number(erMid.paidAmount), 100);
      assert.equal(Number(erMid.outstandingBalance), 100);
      assert.equal(erMid.paymentStatus, "PARTIALLY_PAID");

      await db.$transaction(async (tx) => {
        const pNo2 = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
        await tx.employeeReimbursementPayment.create({
          data: {
            paymentNumber: pNo2,
            employeeReimbursementId: erA.id,
            settlementId: setA.id,
            iouId: iouA.id,
            jobId: autoJob.id,
            employeeId: emp.id,
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            amount: "100.00",
            paymentMethod: "Cash",
            status: "ACTIVE",
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouA.id, tx);
      });
      const erPaid = await db.employeeReimbursement.findUniqueOrThrow({ where: { id: erA.id } });
      assert.equal(Number(erPaid.paidAmount), 200);
      assert.equal(Number(erPaid.outstandingBalance), 0);
      assert.equal(erPaid.paymentStatus, "PAID");

      // P&L check: only the LKR 2,700 approved settlement expense counts (reimbursement 200 is not double counted)
      const jobFull = await db.job.findUniqueOrThrow({
        where: { id: autoJob.id },
        include: {
          costItems: true,
          supplierInvoices: { where: { deletedAt: null }, include: { items: true } },
          additionalExpenses: true,
          iouSettlementExpenses: {
            where: { status: "ACTIVE", settlement: { deletedAt: null, status: "APPROVED" } },
            include: { settlement: { include: { iou: true } } },
          },
        },
      });
      const fin = computeJobFinancialAnalysis({
        approvedJobRevenue: jobFull.grandTotal,
        fallbackTotalCost: jobFull.totalCost,
        costItems: jobFull.costItems,
        supplierInvoices: jobFull.supplierInvoices,
        additionalExpenses: jobFull.additionalExpenses,
        iouSettlementExpenses: jobFull.iouSettlementExpenses,
      });
      assert.equal(fin.overview.iouExpensesTotal, 2700);
      assert.equal(fin.overview.totalActualCost, 2700);

      // Scenario B (Exact 2,500 vs 2,500 -> 0 records) & Scenario C (Lower 2,300 vs 2,500 -> 0 records) & Rejected Guard
      for (const [label, status, amt] of [
        ["B", "APPROVED", "2500.00"],
        ["C", "APPROVED", "2300.00"],
        ["REJ", "REJECTED", "2700.00"],
      ] as const) {
        const iouTest = await db.iou.create({
          data: {
            iouNumber: `IOU-${label}-${suffix}`,
            jobId: autoJob.id,
            requestedById: emp.id,
            iouDate: new Date("2026-12-14T00:00:00Z"),
            purpose: `Scenario ${label}`,
            amountRequested: "2800.00",
            amountApproved: "2500.00",
            amountIssued: "2500.00",
            remainingBalance: "2500.00",
            status: "ISSUED",
            createdById: emp.id,
            requestedComponents: {
              create: {
                jobId: autoJob.id,
                jobCostCategoryId: compItem.categoryId,
                jobCostItemId: compItem.id,
                categoryName: "Materials",
                itemNumber: 1,
                itemDescription: compItem.description,
                estimatedQuantity: "1.0000",
                estimatedRate: "3000.00",
                estimatedTotalCost: "3000.00",
                requestedAmount: "2800.00",
                approvedAmount: "2500.00",
              },
            },
          },
        });
        extraIouIds.push(iouTest.id);
        const stRow = await db.iouSettlement.create({
          data: {
            settlementNumber: `SET-${label}-${suffix}`,
            iouId: iouTest.id,
            jobId: autoJob.id,
            employeeId: emp.id,
            settlementDate: new Date("2026-12-14T00:00:00Z"),
            status,
            totalExpenseAmount: amt,
            createdById: emp.id,
            items: {
              create: {
                jobId: autoJob.id,
                rowNumber: 1,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: false,
                jobCostCategoryId: compItem.categoryId,
                jobCostCategoryName: "Materials",
                jobCostItemId: compItem.id,
                componentName: compItem.description,
                description: `Scenario ${label}`,
                amount: amt,
                status: "ACTIVE",
                approvalStatus: status === "APPROVED" ? "APPROVED" : "REJECTED",
              },
            },
          },
        });
        await db.$transaction(async (tx) => {
          await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
            settlementId: stRow.id,
            actorUserId: admin.id,
          });
          await recalculateIouFinancesTx(iouTest.id, tx);
        });
        assert.equal(await db.employeeReimbursement.count({ where: { settlementId: stRow.id } }), 0);
      }
    }

    console.log("5. Testing Fund Issued vs Actual Expense Cases 1-7 (2,350 orig/req/appr, 1,500 Fund Issued)...");
    if (caps.hasEmployeeReimbursements && caps.hasCompIssuedAmount && caps.hasReimbFundIssued) {
      const fJob = await db.job.create({
        data: {
          jobCode: `JOB-FUND-${suffix}`,
          name: `Fund Issued Test Job ${suffix}`,
          clientName: "Test Client",
          date: "2026-12-14",
          totalCost: "2350.00",
          grandTotal: "3000.00",
          status: "APPROVED",
          submittedById: admin.id,
        },
      });
      const fCat = await db.jobCostCategory.create({
        data: {
          jobId: fJob.id,
          name: "Hardware",
          sortOrder: 1,
          subtotal: "2350.00",
        },
      });
      const fComp = await db.jobCostItem.create({
        data: {
          jobId: fJob.id,
          categoryId: fCat.id,
          itemNumber: 1,
          description: "Aluminum Frame Component",
          rcNrc: "NRC",
          quantity: "1.0000",
          rate: "2350.00",
          totalCost: "2350.00",
        },
      });

      const makeIssuedIou = async (tag: string) => {
        const created = await db.iou.create({
          data: {
            iouNumber: `IOU-${tag}-${suffix}`,
            jobId: fJob.id,
            requestedById: emp.id,
            iouDate: new Date("2026-12-14T00:00:00Z"),
            purpose: `Fund Issued case ${tag}`,
            amountRequested: "2350.00",
            amountApproved: "2350.00",
            amountIssued: "1500.00",
            remainingBalance: "1500.00",
            status: "ISSUED",
            createdById: emp.id,
            requestedComponents: {
              create: {
                jobId: fJob.id,
                jobCostCategoryId: fCat.id,
                jobCostItemId: fComp.id,
                categoryName: "Hardware",
                itemNumber: 1,
                itemDescription: fComp.description,
                estimatedQuantity: "1.0000",
                estimatedRate: "2350.00",
                estimatedTotalCost: "2350.00",
                requestedAmount: "2350.00",
                approvedAmount: "2350.00",
                issuedAmount: "1500.00",
              },
            },
          },
        });
        extraIouIds.push(created.id);
        return created;
      };

      // Case 1, 4, 5, 6, 7: 2,350 orig/req/appr | 1,500 Fund Issued | 1,700 Actual Expense -> LKR 200 after approval
      const iouF1 = await makeIssuedIou("F1");
      const baseF1 = await resolveSettlementLineApprovedBaselinesTx(db, {
        iouId: iouF1.id,
        items: [{ jobCostItemId: fComp.id, isUnbudgeted: false, amount: 1700 }],
      });
      assert.equal(baseF1.lines[0].originalComponentAmount, 2350);
      assert.equal(baseF1.lines[0].requestedIouAmount, 2350);
      assert.equal(baseF1.lines[0].approvedIouAmount, 2350);
      assert.equal(baseF1.lines[0].actualFundIssued, 1500);
      assert.equal(baseF1.lines[0].companyAdvanceAmount, 1500);
      assert.equal(baseF1.lines[0].personalMoneyAmount, 200);

      // Submit WITHOUT approval (Case 4) -> 0 EmployeeReimbursement created
      const setF1 = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-F1-${suffix}`,
          iouId: iouF1.id,
          jobId: fJob.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "1700.00",
          createdById: emp.id,
          items: {
            create: {
              jobId: fJob.id,
              rowNumber: 1,
              expenseDate: new Date("2026-12-14T00:00:00Z"),
              isUnbudgeted: false,
              jobCostCategoryId: fCat.id,
              jobCostCategoryName: "Hardware",
              jobCostItemId: fComp.id,
              componentName: fComp.description,
              description: "Actual spent 1,700 vs 1,500 issued",
              amount: "1700.00",
              paymentSource: baseF1.lines[0].paymentSource,
              companyAdvanceAmount: baseF1.lines[0].companyAdvanceAmount.toFixed(2),
              personalMoneyAmount: baseF1.lines[0].personalMoneyAmount.toFixed(2),
              status: "ACTIVE",
            },
          },
        },
      });
      await db.$transaction(async (tx) => {
        const pre = await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: setF1.id,
          actorUserId: admin.id,
        });
        assert.equal(pre.skipped, true);
        assert.equal(pre.createdCount, 0);
      });
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setF1.id } }), 0);

      // Complete final approval (Case 5) -> Exactly 1 EmployeeReimbursement of LKR 200 created
      await db.$transaction(async (tx) => {
        await tx.iouSettlementExpenseItem.updateMany({
          where: { settlementId: setF1.id, status: "ACTIVE" },
          data: { approvalStatus: "APPROVED", approvedById: admin.id, decidedById: admin.id },
        });
        await tx.iouSettlement.update({
          where: { id: setF1.id },
          data: { status: "APPROVED", approvedById: admin.id, approvedAt: new Date("2026-12-14T00:00:00Z") },
        });
        const okSync = await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: setF1.id,
          actorUserId: admin.id,
          approvalDate: new Date("2026-12-14T00:00:00Z"),
        });
        assert.equal(okSync.createdCount, 1);
        await recalculateIouFinancesTx(iouF1.id, tx);
      });

      // Duplicate / repeated approvals (Case 6) -> No duplicate reimbursement
      await Promise.all([
        db.$transaction((tx) =>
          syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, { settlementId: setF1.id, actorUserId: admin.id })
        ),
        db.$transaction((tx) =>
          syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, { settlementId: setF1.id, actorUserId: admin.id })
        ),
      ]);
      const erRowsF1 = await db.employeeReimbursement.findMany({ where: { settlementId: setF1.id } });
      assert.equal(erRowsF1.length, 1);
      assert.equal(Number(erRowsF1[0].originalComponentAmount), 2350);
      assert.equal(Number(erRowsF1[0].requestedIouAmount), 2350);
      assert.equal(Number(erRowsF1[0].approvedIouAmount), 2350);
      assert.equal(Number(erRowsF1[0].actualFundIssued), 1500);
      assert.equal(Number(erRowsF1[0].actualSettlementExpense), 1700);
      assert.equal(Number(erRowsF1[0].employeePersonalContribution), 200);
      assert.equal(Number(erRowsF1[0].reimbursementAmount), 200);
      assert.equal(erRowsF1[0].paymentStatus, "PENDING");

      // Partial payments 100 -> 100 -> Paid (Case 7)
      await db.$transaction(async (tx) => {
        const pn1 = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
        await tx.employeeReimbursementPayment.create({
          data: {
            paymentNumber: pn1,
            employeeReimbursementId: erRowsF1[0].id,
            settlementId: setF1.id,
            iouId: iouF1.id,
            jobId: fJob.id,
            employeeId: emp.id,
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            amount: "100.00",
            paymentMethod: "Cash",
            status: "ACTIVE",
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouF1.id, tx);
      });
      const midF1 = await db.employeeReimbursement.findUniqueOrThrow({ where: { id: erRowsF1[0].id } });
      assert.equal(Number(midF1.outstandingBalance), 100);
      assert.equal(midF1.paymentStatus, "PARTIALLY_PAID");

      await db.$transaction(async (tx) => {
        const pn2 = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
        await tx.employeeReimbursementPayment.create({
          data: {
            paymentNumber: pn2,
            employeeReimbursementId: erRowsF1[0].id,
            settlementId: setF1.id,
            iouId: iouF1.id,
            jobId: fJob.id,
            employeeId: emp.id,
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            amount: "100.00",
            paymentMethod: "Bank Transfer",
            status: "ACTIVE",
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouF1.id, tx);
      });
      const paidF1 = await db.employeeReimbursement.findUniqueOrThrow({ where: { id: erRowsF1[0].id } });
      assert.equal(Number(paidF1.outstandingBalance), 0);
      assert.equal(paidF1.paymentStatus, "PAID");

      // Case 2: Fund Issued 1,500 | Actual Expense 1,500 -> 0 reimbursement
      const iouF2 = await makeIssuedIou("F2");
      const setF2 = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-F2-${suffix}`,
          iouId: iouF2.id,
          jobId: fJob.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "APPROVED",
          totalExpenseAmount: "1500.00",
          createdById: emp.id,
          items: {
            create: {
              jobId: fJob.id,
              rowNumber: 1,
              expenseDate: new Date("2026-12-14T00:00:00Z"),
              isUnbudgeted: false,
              jobCostItemId: fComp.id,
              componentName: fComp.description,
              description: "Exact 1,500 spend",
              amount: "1500.00",
              status: "ACTIVE",
              approvalStatus: "APPROVED",
            },
          },
        },
      });
      await db.$transaction(async (tx) => {
        await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, { settlementId: setF2.id, actorUserId: admin.id });
        await recalculateIouFinancesTx(iouF2.id, tx);
      });
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setF2.id } }), 0);

      // Case 3: Fund Issued 1,500 | Actual Expense 1,300 -> 0 reimbursement, unused fund 200 via IouReturn
      const iouF3 = await makeIssuedIou("F3");
      const setF3 = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-F3-${suffix}`,
          iouId: iouF3.id,
          jobId: fJob.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "APPROVED",
          totalExpenseAmount: "1300.00",
          createdById: emp.id,
          items: {
            create: {
              jobId: fJob.id,
              rowNumber: 1,
              expenseDate: new Date("2026-12-14T00:00:00Z"),
              isUnbudgeted: false,
              jobCostItemId: fComp.id,
              componentName: fComp.description,
              description: "Under-spend 1,300 vs 1,500 issued",
              amount: "1300.00",
              status: "ACTIVE",
              approvalStatus: "APPROVED",
            },
          },
        },
      });
      await db.$transaction(async (tx) => {
        await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, { settlementId: setF3.id, actorUserId: admin.id });
        await recalculateIouFinancesTx(iouF3.id, tx);
      });
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setF3.id } }), 0);
      const iouF3AfterSet = await db.iou.findUniqueOrThrow({ where: { id: iouF3.id } });
      assert.equal(Number(iouF3AfterSet.remainingBalance), 200);
      assert.equal(Number(iouF3AfterSet.reimbursementDue), 0);

      // Record cash return of LKR 200 unused fund -> closes IOU cleanly to SETTLED
      await db.$transaction(async (tx) => {
        await tx.iouReturn.create({
          data: {
            returnNumber: `RET-F3-${suffix}`,
            iouId: iouF3.id,
            jobId: fJob.id,
            returnDate: new Date("2026-12-14T00:00:00Z"),
            amount: "200.00",
            paymentMethod: "Cash",
            status: "RECORDED",
            receivedById: admin.id,
            returnedById: emp.id,
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouF3.id, tx);
      });
      const iouF3Settled = await db.iou.findUniqueOrThrow({ where: { id: iouF3.id } });
      assert.equal(Number(iouF3Settled.totalReturnedAmount), 200);
      assert.equal(Number(iouF3Settled.remainingBalance), 0);
      assert.equal(iouF3Settled.status, "SETTLED");

      // Test 11: Bidirectional reimbursement sync between IouReimbursement (Pay Reimbursement) & EmployeeReimbursement
      console.log("11. Testing bidirectional reimbursement sync & duplicate payment prevention...");
      const iouF4 = await makeIssuedIou("F4");
      const setF4 = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-F4-${suffix}`,
          iouId: iouF4.id,
          jobId: fJob.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "APPROVED",
          approvedById: admin.id,
          approvedAt: new Date("2026-12-14T00:00:00Z"),
          totalExpenseAmount: "1700.00",
          createdById: emp.id,
          items: {
            create: {
              jobId: fJob.id,
              rowNumber: 1,
              expenseDate: new Date("2026-12-14T00:00:00Z"),
              isUnbudgeted: false,
              jobCostCategoryId: fCat.id,
              jobCostCategoryName: "Hardware",
              jobCostItemId: fComp.id,
              componentName: fComp.description,
              description: "Channel A Pay Reimbursement test",
              amount: "1700.00",
              paymentSource: "SPLIT",
              companyAdvanceAmount: "1500.00",
              personalMoneyAmount: "200.00",
              approvalStatus: "APPROVED",
              approvedById: admin.id,
              decidedById: admin.id,
              status: "ACTIVE",
            },
          },
        },
      });
      await db.$transaction(async (tx) => {
        await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: setF4.id,
          actorUserId: admin.id,
        });
        await recalculateIouFinancesTx(iouF4.id, tx);
      });
      const erF4Before = await db.employeeReimbursement.findFirstOrThrow({
        where: { settlementId: setF4.id },
      });
      assert.equal(erF4Before.paymentStatus, "PENDING");
      assert.equal(Number(erF4Before.outstandingBalance), 200);

      // Pay via Channel A (IouReimbursement PAID with settlementId null)
      await db.$transaction(async (tx) => {
        await tx.iouReimbursement.create({
          data: {
            reimbursementNumber: `RMB-F4-${suffix}`,
            iouId: iouF4.id,
            settlementId: null,
            jobId: fJob.id,
            employeeId: emp.id,
            amount: "200.00",
            status: "PAID",
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            paymentMethod: "Bank Transfer",
            authorizedById: admin.id,
            authorizedAt: new Date(),
            paidById: admin.id,
            paidAt: new Date(),
            createdById: admin.id,
          },
        });
        await recalculateIouFinancesTx(iouF4.id, tx);
      });

      const [iouF4After, setF4After, erF4After] = await Promise.all([
        db.iou.findUniqueOrThrow({ where: { id: iouF4.id } }),
        db.iouSettlement.findUniqueOrThrow({ where: { id: setF4.id } }),
        db.employeeReimbursement.findUniqueOrThrow({ where: { id: erF4Before.id } }),
      ]);
      assert.equal(Number(iouF4After.reimbursementDue), 0);
      assert.equal(iouF4After.status, "SETTLED");
      assert.equal(Number(setF4After.reimbursementPaidAmount), 200);
      assert.equal(Number(setF4After.employeeReimbursementPayable), 0);
      assert.equal(setF4After.reimbursementStatus, "PAID");
      assert.equal(Number(erF4After.paidAmount), 200);
      assert.equal(Number(erF4After.outstandingBalance), 0);
      assert.equal(erF4After.paymentStatus, "PAID");

      // Clean up temporary fJob after all assertions
      await db.employeeReimbursementPayment.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.employeeReimbursement.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.iouReimbursement.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.iouReturn.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.additionalCostApproval.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.iouSettlement.deleteMany({ where: { iouId: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.iou.deleteMany({ where: { id: { in: [iouF1.id, iouF2.id, iouF3.id, iouF4.id] } } }).catch(() => {});
      await db.job.deleteMany({ where: { id: fJob.id } }).catch(() => {});
    }

    console.log("ALL PO LOCK & EMPLOYEE REIMBURSEMENT DB TESTS PASSED!");
  } finally {
    console.log("Cleaning up temporary DB records...");
    const allCleanupIouIds = [iouId, ...extraIouIds].filter(Boolean) as string[];
    if (allCleanupIouIds.length > 0) {
      if (caps.hasEmployeeReimbursementPayments) {
        await db.employeeReimbursementPayment
          .deleteMany({ where: { iouId: { in: allCleanupIouIds } } })
          .catch(() => {});
      }
      if (caps.hasEmployeeReimbursements) {
        await db.employeeReimbursement
          .deleteMany({ where: { iouId: { in: allCleanupIouIds } } })
          .catch(() => {});
      }
      await db.additionalCostApproval.deleteMany({ where: { iouId: { in: allCleanupIouIds } } }).catch(() => {});
      await db.iouSettlement.deleteMany({ where: { iouId: { in: allCleanupIouIds } } }).catch(() => {});
      await db.iou.deleteMany({ where: { id: { in: allCleanupIouIds } } }).catch(() => {});
    }
    const poIds = [po1Id, po2Id].filter(Boolean) as string[];
    if (poIds.length > 0) {
      if (caps.hasPoComponentLocks) {
        await db.poComponentLock.deleteMany({ where: { purchaseOrderId: { in: poIds } } }).catch(() => {});
      }
      await db.purchaseOrder.deleteMany({ where: { id: { in: poIds } } }).catch(() => {});
    }
    if (job2Id) {
      await db.job.deleteMany({ where: { id: job2Id } }).catch(() => {});
    }
    if (jobId) {
      await db.job.deleteMany({ where: { id: jobId } }).catch(() => {});
    }
    if (supplierId) {
      await db.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
    }
    const uids = [userAdminId, userEmpId].filter(Boolean) as string[];
    if (uids.length > 0) {
      await db.user.deleteMany({ where: { id: { in: uids } } }).catch(() => {});
    }
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("DB test failed:", err);
  process.exit(1);
});
