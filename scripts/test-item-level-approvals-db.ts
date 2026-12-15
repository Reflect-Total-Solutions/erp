import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { recalculateJobFinances } from "../src/lib/financial-recalculation";
import {
  decideIouSettlementExpenseItemTx,
  assertSettlementReadyToFinalizeOrAdvanceStageTx,
  resetSettlementItemsApprovalForCycleTx,
} from "../src/lib/iou-settlement-item-approvals";
import {
  startApprovalWorkflowTx,
  executeApprovalWorkflowActionTx,
} from "../src/lib/approval-engine";
import { generateNextEmployeeReimbursementPaymentNumberTx, recalculateIouFinancesTx } from "../src/lib/iou-helpers";

const db = new PrismaClient();

async function main() {
  const suffix = `TIA-${Date.now()}`;
  const createdUserIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdWorkflowIds: string[] = [];
  const createdJobIds: string[] = [];
  const createdIouIds: string[] = [];
  const createdSettlementIds: string[] = [];

  try {
    console.log("1. Setting up test users, Job, Approved IOU, and Multi-Stage Approval Template...");
    const pwHash = "$argon2id$v=19$m=65536,t=3,p=4$test-placeholder-hash";
    const [emp, stage1Approver, stage2Approver, outsiderAdmin] = await Promise.all([
      db.user.create({
        data: {
          name: `Emp ${suffix}`,
          email: `emp-${suffix.toLowerCase()}@test.local`,
          passwordHash: pwHash,
          isActive: true,
        },
      }),
      db.user.create({
        data: {
          name: `Stage1 Approver ${suffix}`,
          email: `s1-${suffix.toLowerCase()}@test.local`,
          passwordHash: pwHash,
          isActive: true,
        },
      }),
      db.user.create({
        data: {
          name: `Stage2 Approver ${suffix}`,
          email: `s2-${suffix.toLowerCase()}@test.local`,
          passwordHash: pwHash,
          isActive: true,
        },
      }),
      db.user.create({
        data: {
          name: `Outsider Admin ${suffix}`,
          email: `out-${suffix.toLowerCase()}@test.local`,
          passwordHash: pwHash,
          isActive: true,
        },
      }),
    ]);
    createdUserIds.push(emp.id, stage1Approver.id, stage2Approver.id, outsiderAdmin.id);

    const job = await db.job.create({
      data: {
        jobCode: `JOB-${suffix}`,
        name: `Item Approval Job ${suffix}`,
        clientName: "Test Client",
        date: "2026-12-14",
        totalCost: "50000.00",
        grandTotal: "120000.00",
        status: "APPROVED",
        submittedById: emp.id,
      },
    });
    createdJobIds.push(job.id);

    const cat = await db.jobCostCategory.create({
      data: { jobId: job.id, name: "Materials", subtotal: "25000.00", sortOrder: 1 },
    });
    const compMat = await db.jobCostItem.create({
      data: {
        jobId: job.id,
        categoryId: cat.id,
        itemNumber: 1,
        description: "Material Purchase",
        quantity: "1.0000",
        rate: "25000.00",
        totalCost: "25000.00",
      },
    });

    const iou1 = await db.iou.create({
      data: {
        iouNumber: `IOU-1-${suffix}`,
        jobId: job.id,
        requestedById: emp.id,
        iouDate: new Date("2026-12-14T00:00:00Z"),
        purpose: "Materials & Site Expenses",
        amountRequested: "40000.00",
        amountApproved: "40000.00",
        amountIssued: "40000.00",
        remainingBalance: "40000.00",
        status: "ISSUED",
        createdById: emp.id,
        requestedComponents: {
          create: {
            jobId: job.id,
            jobCostCategoryId: cat.id,
            jobCostItemId: compMat.id,
            categoryName: "Materials",
            itemNumber: 1,
            itemDescription: "Material Purchase",
            estimatedQuantity: "1.0000",
            estimatedRate: "25000.00",
            estimatedTotalCost: "25000.00",
            requestedAmount: "20000.00",
            approvedAmount: "20000.00",
            issuedAmount: "20000.00",
          },
        },
      },
    });
    createdIouIds.push(iou1.id);

    // Pause any existing active templates for iouSettlements:IOU_SETTLEMENT_APPROVAL cleanly within test & restore after
    const prevActiveTpls = await db.approvalTemplate.findMany({
      where: {
        moduleKey: "iouSettlements",
        operationKey: "IOU_SETTLEMENT_APPROVAL",
        isActive: true,
      },
      select: { id: true },
    });

    try {
      if (prevActiveTpls.length > 0) {
        await db.approvalTemplate.updateMany({
          where: { id: { in: prevActiveTpls.map((t) => t.id) } },
          data: { isActive: false },
        });
      }

      // 2. Test direct single-level settlement with mixed item decisions (Approve 25k mat [20k issued -> 5k reimb], Reject 8k transport, Approve 15k labour)
      console.log("2. Testing independent Approve/Reject, Pending guard, Partial Approval, P&L & Reimbursement...");
      const setMixed = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-MIX-${suffix}`,
          iouId: iou1.id,
          jobId: job.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "48000.00",
          pendingExpenseAmount: "48000.00",
          createdById: emp.id,
          submittedById: emp.id,
          items: {
            create: [
              {
                jobId: job.id,
                rowNumber: 1,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: false,
                jobCostCategoryId: cat.id,
                jobCostCategoryName: "Materials",
                jobCostItemId: compMat.id,
                componentName: "Material Purchase",
                description: "Bought cement and boards",
                amount: "25000.00",
                paymentSource: "SPLIT",
                companyAdvanceAmount: "20000.00",
                personalMoneyAmount: "5000.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
              {
                jobId: job.id,
                rowNumber: 2,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: true,
                componentName: "Transport",
                expenseClassification: "Transport & Delivery",
                description: "Unverified cab claim",
                amount: "8000.00",
                paymentSource: "EMPLOYEE_PERSONAL",
                companyAdvanceAmount: "0.00",
                personalMoneyAmount: "8000.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
              {
                jobId: job.id,
                rowNumber: 3,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: true,
                componentName: "Labour",
                expenseClassification: "Site Labour",
                description: "Site installation labour",
                amount: "15000.00",
                paymentSource: "COMPANY_ADVANCE",
                companyAdvanceAmount: "15000.00",
                personalMoneyAmount: "0.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
            ],
          },
        },
        include: { items: { orderBy: { rowNumber: "asc" } } },
      });
      createdSettlementIds.push(setMixed.id);
      const [itemMat, itemTrans, itemLab] = setMixed.items;

      // Approve Material Purchase (item 1) while Transport & Labour remain PENDING
      const r1 = await db.$transaction((tx) =>
        decideIouSettlementExpenseItemTx(tx, {
          settlementId: setMixed.id,
          itemId: itemMat.id,
          actorUserId: stage1Approver.id,
          isAdmin: true,
          decision: "APPROVED",
          comment: "Material invoice verified",
        })
      );
      assert.equal(r1.finalizedStatus, "SUBMITTED");
      assert.equal(r1.itemApprovalSummary.approvedExpenseAmount, 25000);
      assert.equal(r1.itemApprovalSummary.pendingExpenseAmount, 23000);
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setMixed.id } }), 0);

      // Finalizing settlement MUST fail while pending items exist!
      await assert.rejects(
        () => db.$transaction((tx) => assertSettlementReadyToFinalizeOrAdvanceStageTx(tx, setMixed.id)),
        (err: any) => err?.status === 422 && /PENDING/i.test(err?.message || "")
      );

      // Verify Job P&L is STILL 0 while settlement is SUBMITTED
      const jobSnapPending = await recalculateJobFinances(job.id, db);
      assert.equal(jobSnapPending.iouExpensesTotal, 0);

      // Duplicate decision on already APPROVED item 1 -> MUST fail with 409
      await assert.rejects(
        () =>
          db.$transaction((tx) =>
            decideIouSettlementExpenseItemTx(tx, {
              settlementId: setMixed.id,
              itemId: itemMat.id,
              actorUserId: stage1Approver.id,
              isAdmin: true,
              decision: "REJECTED",
              comment: "Cannot flip decided item",
            })
          ),
        (err: any) => err?.status === 409
      );

      // Reject Transport (item 2) -> must require reason >= 3 chars, Labour remains PENDING
      await assert.rejects(
        () =>
          db.$transaction((tx) =>
            decideIouSettlementExpenseItemTx(tx, {
              settlementId: setMixed.id,
              itemId: itemTrans.id,
              actorUserId: stage1Approver.id,
              isAdmin: true,
              decision: "REJECTED",
              comment: "No",
            })
          ),
        (err: any) => err?.status === 422
      );

      const r2 = await db.$transaction((tx) =>
        decideIouSettlementExpenseItemTx(tx, {
          settlementId: setMixed.id,
          itemId: itemTrans.id,
          actorUserId: stage1Approver.id,
          isAdmin: true,
          decision: "REJECTED",
          comment: "Missing official taxi receipt",
        })
      );
      assert.equal(r2.finalizedStatus, "SUBMITTED");
      assert.equal(r2.itemApprovalSummary.approvedExpenseAmount, 25000);
      assert.equal(r2.itemApprovalSummary.rejectedExpenseAmount, 8000);
      assert.equal(r2.itemApprovalSummary.pendingExpenseAmount, 15000);

      // Approve Labour (item 3) -> 0 pending left! Settlement finalizes to PARTIALLY_APPROVED!
      const r3 = await db.$transaction((tx) =>
        decideIouSettlementExpenseItemTx(tx, {
          settlementId: setMixed.id,
          itemId: itemLab.id,
          actorUserId: stage1Approver.id,
          isAdmin: true,
          decision: "APPROVED",
          comment: "Labour sheet checked",
        })
      );
      assert.equal(r3.finalizedStatus, "PARTIALLY_APPROVED");
      assert.equal(r3.itemApprovalSummary.approvedExpenseAmount, 40000);
      assert.equal(r3.itemApprovalSummary.rejectedExpenseAmount, 8000);
      assert.equal(r3.itemApprovalSummary.pendingExpenseAmount, 0);

      // P&L check: strictly LKR 40,000 (25k + 15k), NEVER rejected Transport (8k)!
      const jobSnapPartial = await recalculateJobFinances(job.id, db);
      assert.equal(jobSnapPartial.iouExpensesTotal, 40000);
      assert.equal(jobSnapPartial.totalActualCost, 40000);

      // EmployeeReimbursement check: strictly Material (5,000), NEVER rejected Transport (8,000)!
      const erRows = await db.employeeReimbursement.findMany({
        where: { settlementId: setMixed.id },
      });
      assert.equal(erRows.length, 1);
      assert.equal(erRows[0].settlementExpenseItemId, itemMat.id);
      assert.equal(Number(erRows[0].reimbursementAmount), 5000);

      // Verify existing payment history preservation + reset preserves prior history rows
      await db.$transaction(async (tx) => {
        const payNo = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
        await tx.employeeReimbursementPayment.create({
          data: {
            paymentNumber: payNo,
            employeeReimbursementId: erRows[0].id,
            settlementId: setMixed.id,
            iouId: iou1.id,
            jobId: job.id,
            employeeId: emp.id,
            paymentDate: new Date("2026-12-14T00:00:00Z"),
            amount: "2000.00",
            paymentMethod: "Cash",
            status: "ACTIVE",
            createdById: stage1Approver.id,
          },
        });
        await recalculateIouFinancesTx(iou1.id, tx);
      });
      const erAfterPay = await db.employeeReimbursement.findUniqueOrThrow({ where: { id: erRows[0].id } });
      assert.equal(Number(erAfterPay.paidAmount), 2000);
      assert.equal(Number(erAfterPay.outstandingBalance), 3000);
      assert.equal(erAfterPay.paymentStatus, "PARTIALLY_PAID");

      // Clean up mixed settlement's P&L impact by testing audit-history-preserving reset separately
      const histCount = await db.iouSettlementExpenseApprovalHistory.count({
        where: { settlementId: setMixed.id },
      });
      assert.equal(histCount, 3);

      // 3. Multi-Stage Dynamic Approval Workflow + Concurrency + Stage Authorization check
      console.log("3. Testing Dynamic Approval Stage Authorization & Concurrency...");
      const tpl = await db.approvalTemplate.create({
        data: {
          name: `Test Settlement 2-Stage ${suffix}`,
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          isActive: true,
          isDefault: true,
          requireApproval: true,
          createdById: outsiderAdmin.id,
          stages: {
            create: [
              {
                stageOrder: 1,
                stageName: "Operations Review",
                approvalRule: "ANY_ONE",
                isActive: true,
                approvers: { create: { userId: stage1Approver.id, isRequired: true } },
              },
              {
                stageOrder: 2,
                stageName: "Finance Approval",
                approvalRule: "ANY_ONE",
                isActive: true,
                approvers: { create: { userId: stage2Approver.id, isRequired: true } },
              },
            ],
          },
        },
      });
      createdTemplateIds.push(tpl.id);

      const iou2 = await db.iou.create({
        data: {
          iouNumber: `IOU-2-${suffix}`,
          jobId: job.id,
          requestedById: emp.id,
          iouDate: new Date("2026-12-14T00:00:00Z"),
          purpose: "Dynamic Workflow IOU",
          amountRequested: "10000.00",
          amountApproved: "10000.00",
          amountIssued: "10000.00",
          remainingBalance: "10000.00",
          status: "ISSUED",
          createdById: emp.id,
        },
      });
      createdIouIds.push(iou2.id);

      const setDyn = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-DYN-${suffix}`,
          iouId: iou2.id,
          jobId: job.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "11000.00",
          pendingExpenseAmount: "11000.00",
          createdById: emp.id,
          submittedById: emp.id,
          items: {
            create: [
              {
                jobId: job.id,
                rowNumber: 1,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: true,
                componentName: "Hardware A",
                description: "Bolts",
                amount: "6000.00",
                paymentSource: "COMPANY_ADVANCE",
                companyAdvanceAmount: "6000.00",
                personalMoneyAmount: "0.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
              {
                jobId: job.id,
                rowNumber: 2,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: true,
                componentName: "Hardware B",
                description: "Extra cables",
                amount: "5000.00",
                paymentSource: "COMPANY_ADVANCE",
                companyAdvanceAmount: "5000.00",
                personalMoneyAmount: "0.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
            ],
          },
        },
        include: { items: { orderBy: { rowNumber: "asc" } } },
      });
      createdSettlementIds.push(setDyn.id);

      const wf = await db.$transaction((tx) =>
        startApprovalWorkflowTx(tx, {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: setDyn.id,
          recordReference: setDyn.settlementNumber,
          jobId: job.id,
          submittedById: emp.id,
        })
      );
      assert.ok(wf);
      createdWorkflowIds.push(wf.id);

      const [dynA, dynB] = setDyn.items;

      // Unassigned admin AND Stage 2 approver MUST be blocked with 403 while Stage 1 is PENDING
      await assert.rejects(
        () =>
          db.$transaction((tx) =>
            decideIouSettlementExpenseItemTx(tx, {
              settlementId: setDyn.id,
              itemId: dynA.id,
              actorUserId: outsiderAdmin.id,
              isAdmin: true,
              decision: "APPROVED",
            })
          ),
        (err: any) => err?.status === 403
      );
      await assert.rejects(
        () =>
          db.$transaction((tx) =>
            decideIouSettlementExpenseItemTx(tx, {
              settlementId: setDyn.id,
              itemId: dynA.id,
              actorUserId: stage2Approver.id,
              isAdmin: false,
              decision: "APPROVED",
            })
          ),
        (err: any) => err?.status === 403
      );

      // Concurrent approval attempts on dynA -> strictly 1 succeeds, 1 gets 409 Conflict!
      const concurrentSame = await Promise.allSettled([
        db.$transaction((tx) =>
          decideIouSettlementExpenseItemTx(tx, {
            settlementId: setDyn.id,
            itemId: dynA.id,
            actorUserId: stage1Approver.id,
            decision: "APPROVED",
            comment: "First concurrent call",
          })
        ),
        db.$transaction((tx) =>
          decideIouSettlementExpenseItemTx(tx, {
            settlementId: setDyn.id,
            itemId: dynA.id,
            actorUserId: stage1Approver.id,
            decision: "APPROVED",
            comment: "Second concurrent call",
          })
        ),
      ]);
      const okSame = concurrentSame.filter((r) => r.status === "fulfilled");
      const failSame = concurrentSame.filter((r) => r.status === "rejected");
      assert.equal(okSame.length, 1);
      assert.equal(failSame.length, 1);
      assert.equal((failSame[0] as PromiseRejectedResult).reason?.status, 409);

      // Stage 1 cannot complete while dynB is still PENDING
      await assert.rejects(
        () =>
          db.$transaction((tx) =>
            executeApprovalWorkflowActionTx(tx, {
              workflowId: wf.id,
              actorUserId: stage1Approver.id,
              action: "APPROVE",
            })
          ),
        (err: any) => err?.status === 422
      );

      // Stage 1 rejects dynB -> Stage 1 finishes and advances workflow to Stage 2 (settlement STILL SUBMITTED!)
      const dBRes = await db.$transaction((tx) =>
        decideIouSettlementExpenseItemTx(tx, {
          settlementId: setDyn.id,
          itemId: dynB.id,
          actorUserId: stage1Approver.id,
          decision: "REJECTED",
          comment: "Overpriced cables",
        })
      );
      assert.equal(dBRes.finalizedStatus, "SUBMITTED");
      assert.equal(dBRes.workflowAdvanced, true);
      assert.equal(dBRes.workflow?.currentStageOrder, 2);

      // Stage 2 approver finalizes Stage 2 -> Settlement moves to PARTIALLY_APPROVED!
      const wfDone = await db.$transaction((tx) =>
        executeApprovalWorkflowActionTx(tx, {
          workflowId: wf.id,
          actorUserId: stage2Approver.id,
          action: "APPROVE",
          comment: "Finance reviewed mixed decision",
        })
      );
      assert.equal(wfDone.workflowCompleted, true);

      const finalDynSet = await db.iouSettlement.findUniqueOrThrow({ where: { id: setDyn.id } });
      assert.equal(finalDynSet.status, "PARTIALLY_APPROVED");
      assert.equal(Number(finalDynSet.approvedExpenseAmount), 6000);
      assert.equal(Number(finalDynSet.rejectedExpenseAmount), 5000);

      // Reset test preserves prior approval history rows cleanly without deletion
      await db.$transaction((tx) =>
        resetSettlementItemsApprovalForCycleTx(tx, {
          settlementId: setDyn.id,
          actorUserId: outsiderAdmin.id,
          reason: "Audit cycle check",
        })
      );
      const dynHist = await db.iouSettlementExpenseApprovalHistory.findMany({
        where: { settlementId: setDyn.id },
      });
      assert.equal(dynHist.length, 4); // 2 decisions + 2 RESET_TO_PENDING entries

      // Test ALL items rejected -> Settlement becomes REJECTED & zero P&L
      const setAllRej = await db.iouSettlement.create({
        data: {
          settlementNumber: `SET-REJ-${suffix}`,
          iouId: iou2.id,
          jobId: job.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-12-14T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "3000.00",
          pendingExpenseAmount: "3000.00",
          createdById: emp.id,
          submittedById: emp.id,
          items: {
            create: [
              {
                jobId: job.id,
                rowNumber: 1,
                expenseDate: new Date("2026-12-14T00:00:00Z"),
                isUnbudgeted: true,
                componentName: "Only Rejected",
                description: "Invalid claim",
                amount: "3000.00",
                status: "ACTIVE",
                approvalStatus: "PENDING",
              },
            ],
          },
        },
        include: { items: true },
      });
      createdSettlementIds.push(setAllRej.id);
      const wfRej = await db.$transaction((tx) =>
        startApprovalWorkflowTx(tx, {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: setAllRej.id,
          recordReference: setAllRej.settlementNumber,
          jobId: job.id,
          submittedById: emp.id,
        })
      );
      if (wfRej) createdWorkflowIds.push(wfRej.id);

      const rejOut = await db.$transaction((tx) =>
        decideIouSettlementExpenseItemTx(tx, {
          settlementId: setAllRej.id,
          itemId: setAllRej.items[0].id,
          actorUserId: stage1Approver.id,
          decision: "REJECTED",
          comment: "Rejected entirely",
        })
      );
      assert.equal(rejOut.finalizedStatus, "REJECTED");
      assert.equal(await db.employeeReimbursement.count({ where: { settlementId: setAllRej.id } }), 0);

      console.log("ALL INDIVIDUAL EXPENSE-LEVEL APPROVAL DB INTEGRATION TESTS PASSED!");
    } finally {
      if (prevActiveTpls.length > 0) {
        await db.approvalTemplate.updateMany({
          where: { id: { in: prevActiveTpls.map((t) => t.id) } },
          data: { isActive: true },
        });
      }
    }
  } finally {
    if (createdWorkflowIds.length) {
      await db.notification.deleteMany({ where: { approvalWorkflowId: { in: createdWorkflowIds } } }).catch(() => {});
      await db.approvalWorkflow.deleteMany({ where: { id: { in: createdWorkflowIds } } }).catch(() => {});
    }
    if (createdSettlementIds.length) {
      await db.employeeReimbursementPayment.deleteMany({ where: { settlementId: { in: createdSettlementIds } } }).catch(() => {});
      await db.employeeReimbursement.deleteMany({ where: { settlementId: { in: createdSettlementIds } } }).catch(() => {});
      await db.iouSettlement.deleteMany({ where: { id: { in: createdSettlementIds } } }).catch(() => {});
    }
    if (createdIouIds.length) {
      await db.iou.deleteMany({ where: { id: { in: createdIouIds } } }).catch(() => {});
    }
    if (createdJobIds.length) {
      await db.job.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => {});
    }
    if (createdTemplateIds.length) {
      await db.approvalTemplate.deleteMany({ where: { id: { in: createdTemplateIds } } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await db.notification.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});
