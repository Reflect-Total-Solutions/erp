import assert from "node:assert/strict";
import { getPrisma } from "../src/lib/prisma";
import { getDbSchemaCapabilities } from "../src/lib/db-schema-compat";
import {
  acquirePoComponentLocksTx,
  getJobCostItemsWithPoBudget,
  releasePoComponentLocksTx,
} from "../src/lib/po-helpers";
import { recalculateIouFinancesTx, generateNextEmployeeReimbursementPaymentNumberTx } from "../src/lib/iou-helpers";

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

    console.log("ALL PO LOCK & EMPLOYEE REIMBURSEMENT DB TESTS PASSED!");
  } finally {
    console.log("Cleaning up temporary DB records...");
    if (iouId) {
      if (caps.hasEmployeeReimbursementPayments) {
        await db.employeeReimbursementPayment.deleteMany({ where: { iouId } }).catch(() => {});
      }
      await db.iouSettlement.deleteMany({ where: { iouId } }).catch(() => {});
      await db.iou.deleteMany({ where: { id: iouId } }).catch(() => {});
    }
    const poIds = [po1Id, po2Id].filter(Boolean) as string[];
    if (poIds.length > 0) {
      if (caps.hasPoComponentLocks) {
        await db.poComponentLock.deleteMany({ where: { purchaseOrderId: { in: poIds } } }).catch(() => {});
      }
      await db.purchaseOrder.deleteMany({ where: { id: { in: poIds } } }).catch(() => {});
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
