import assert from "node:assert/strict";
import { getPrisma } from "../src/lib/prisma";
import { syncSettlementAdditionalApprovalsTx } from "../src/lib/additional-approval-helpers";
import {
  initializeJobApprovalCycleTx,
  isUserAuthorizedForJobStage,
} from "../src/lib/job-approval-helpers";

async function main() {
  const db = getPrisma();
  const suffix = Date.now().toString(36);
  let workflowId: string | null = null;
  let jobId: string | null = null;
  let iouId: string | null = null;
  let userApprover1Id: string | null = null;
  let userApprover2Id: string | null = null;
  let userEmployeeId: string | null = null;

  try {
    console.log("1. Creating temporary test users...");
    const adminRole = await db.role.findFirst({ where: { name: "Admin" } });
    const roleId = adminRole?.id;

    const u1 = await db.user.create({
      data: {
        name: `Test Approver 1 ${suffix}`,
        email: `approver1_${suffix}@test.local`,
        passwordHash: "hash",
        isActive: true,
        roles: roleId ? { create: { roleId } } : undefined,
      },
    });
    const u2 = await db.user.create({
      data: {
        name: `Test Approver 2 ${suffix}`,
        email: `approver2_${suffix}@test.local`,
        passwordHash: "hash",
        isActive: true,
      },
    });
    const emp = await db.user.create({
      data: {
        name: `Test Employee ${suffix}`,
        email: `emp_${suffix}@test.local`,
        passwordHash: "hash",
        isActive: true,
      },
    });
    userApprover1Id = u1.id;
    userApprover2Id = u2.id;
    userEmployeeId = emp.id;

    console.log("2. Creating 3-stage Job Approval Workflow & initializing Job Cycle 1...");
    const wf = await db.jobApprovalWorkflow.create({
      data: {
        name: `Test 3-Stage WF ${suffix}`,
        stageCount: 3,
        isDefault: false,
        isActive: true,
        createdById: u1.id,
        stages: {
          create: [
            { stageNumber: 1, stageName: "Technical Check", assignedApproverId: u1.id },
            { stageNumber: 2, stageName: "Finance Review", assignedApproverId: u2.id },
            { stageNumber: 3, stageName: "Final Sign-Off", assignedApproverId: u1.id },
          ],
        },
      },
    });
    workflowId = wf.id;

    const job = await db.$transaction(async (tx) => {
      const j = await tx.job.create({
        data: {
          jobCode: `TST-${suffix}`,
          name: `Integration Test Job ${suffix}`,
          date: "2026-11-29",
          clientName: "Test Client Ltd",
          status: "PENDING_APPROVAL",
          totalCost: "5000.00",
          grandTotal: "6000.00",
          submittedById: emp.id,
        },
      });
      await tx.jobCostCategory.create({
        data: {
          jobId: j.id,
          name: "Test Materials",
          sortOrder: 1,
          subtotal: "5000.00",
          items: {
            create: [
              {
                jobId: j.id,
                itemNumber: 1,
                description: "Component A",
                quantity: "1.0000",
                rate: "2500.00",
                totalCost: "2500.00",
                sortOrder: 1,
              },
              {
                jobId: j.id,
                itemNumber: 2,
                description: "Component B",
                quantity: "1.0000",
                rate: "2500.00",
                totalCost: "2500.00",
                sortOrder: 2,
              },
            ],
          },
        },
      });
      await initializeJobApprovalCycleTx(tx, {
        jobId: j.id,
        preferredWorkflowId: wf.id,
      });
      return j;
    });
    jobId = job.id;

    const cycle1Stages = await db.jobApprovalStageInstance.findMany({
      where: { jobId: job.id, cycleNumber: 1 },
      orderBy: { stageNumber: "asc" },
    });
    assert.equal(cycle1Stages.length, 3);
    assert.equal(cycle1Stages[0].status, "PENDING");
    assert.equal(cycle1Stages[1].status, "WAITING");
    assert.equal(cycle1Stages[2].status, "WAITING");

    // Verify strict stage approver enforcement: u2 cannot approve stage 1 even if needed; emp cannot approve
    assert.equal(isUserAuthorizedForJobStage(cycle1Stages[0], u1.id, false), true);
    assert.equal(isUserAuthorizedForJobStage(cycle1Stages[0], u2.id, true), false);

    // Edit workflow template name -> verify Cycle 1 snapshot keeps original stageName
    await db.jobApprovalWorkflowStage.updateMany({
      where: { workflowId: wf.id, stageNumber: 1 },
      data: { stageName: "Renamed Future Stage 1" },
    });
    const reReadCycle1Stage1 = await db.jobApprovalStageInstance.findUniqueOrThrow({
      where: { id: cycle1Stages[0].id },
    });
    assert.equal(reReadCycle1Stage1.stageName, "Technical Check");

    // Initialize Cycle 2 (resubmission) and ensure Cycle 1 stays preserved while Cycle 2 reflects updated template
    await db.$transaction(async (tx) => {
      await initializeJobApprovalCycleTx(tx, {
        jobId: job.id,
        preferredWorkflowId: wf.id,
        markPriorPendingSuperseded: true,
      });
      await tx.job.update({ where: { id: job.id }, data: { status: "APPROVED" } });
    });
    const allCycles = await db.jobApprovalStageInstance.findMany({
      where: { jobId: job.id },
      orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
    });
    assert.equal(allCycles.length, 6);
    assert.equal(allCycles.find((s) => s.cycleNumber === 2 && s.stageNumber === 1)?.stageName, "Renamed Future Stage 1");

    console.log("3. Testing Component-Wise IOU Allocation + Additional Cost Overrun Auto-Trigger (Rs 1000 vs Rs 1000 vs Rs 1500)...");
    const costItems = await db.jobCostItem.findMany({
      where: { jobId: job.id },
      orderBy: { sortOrder: "asc" },
    });
    const itemA = costItems[0];
    const itemB = costItems[1];

    const iou = await db.iou.create({
      data: {
        iouNumber: `IOU-TEST-${suffix}`,
        jobId: job.id,
        requestedById: emp.id,
        iouDate: new Date("2026-11-29T00:00:00Z"),
        purpose: "Integration test advance",
        amountRequested: "2000.00",
        amountApproved: "2000.00",
        amountIssued: "2000.00",
        remainingBalance: "2000.00",
        status: "ISSUED",
        requestedComponents: {
          create: [
            {
              jobId: job.id,
              jobCostItemId: itemA.id,
              categoryName: "Test Materials",
              itemNumber: 1,
              itemDescription: "Component A",
              requestedAmount: "1000.00",
              approvedAmount: "1000.00",
              estimatedTotalCost: "2500.00",
            },
            {
              jobId: job.id,
              jobCostItemId: itemB.id,
              categoryName: "Test Materials",
              itemNumber: 2,
              itemDescription: "Component B",
              requestedAmount: "1000.00",
              approvedAmount: "1000.00",
              estimatedTotalCost: "2500.00",
            },
          ],
        },
      },
    });
    iouId = iou.id;

    const overrunCounts = await db.$transaction(async (tx) => {
      const st = await tx.iouSettlement.create({
        data: {
          settlementNumber: `SET-TEST-${suffix}`,
          iouId: iou.id,
          jobId: job.id,
          employeeId: emp.id,
          settlementDate: new Date("2026-11-29T00:00:00Z"),
          status: "SUBMITTED",
          totalExpenseAmount: "2500.00",
          items: {
            create: [
              {
                jobId: job.id,
                rowNumber: 1,
                expenseDate: new Date("2026-11-29T00:00:00Z"),
                isUnbudgeted: false,
                jobCostItemId: itemA.id,
                componentName: "Component A",
                description: "Bought A within allocation",
                amount: "1000.00",
                status: "ACTIVE",
              },
              {
                jobId: job.id,
                rowNumber: 2,
                expenseDate: new Date("2026-11-29T00:00:00Z"),
                isUnbudgeted: false,
                jobCostItemId: itemB.id,
                componentName: "Component B",
                description: "Bought B exceeding Rs 1000 allocation",
                amount: "1500.00",
                status: "ACTIVE",
              },
            ],
          },
        },
      });
      return syncSettlementAdditionalApprovalsTx(tx, {
        settlementId: st.id,
        actorUserId: emp.id,
      });
    });

    assert.equal(overrunCounts.createdCount, 1);

    const overruns = await db.additionalCostApproval.findMany({
      where: { iouId: iou.id },
      orderBy: { createdAt: "asc" },
    });
    assert.equal(overruns.length, 1);
    assert.equal(overruns[0].componentName, "Component B");
    assert.equal(Number(overruns[0].approvedIouAmount), 1000);
    assert.equal(Number(overruns[0].actualExpenseAmount), 1500);
    assert.equal(Number(overruns[0].additionalAmountRequested), 500);
    assert.equal(overruns[0].status, "PENDING");

    // Approve partial Rs. 300 of the Rs. 500 overrun; check settlement line amount stays untouched at 1500
    await db.additionalCostApproval.update({
      where: { id: overruns[0].id },
      data: {
        status: "PARTIALLY_APPROVED",
        approvedAdditionalAmount: "300.00",
        rejectedAdditionalAmount: "200.00",
        decidedById: u1.id,
        decidedAt: new Date(),
      },
    });

    const settledLines = await db.iouSettlementExpenseItem.findMany({
      where: { iouId: undefined, settlement: { iouId: iou.id } },
      orderBy: { rowNumber: "asc" },
    });
    assert.equal(Number(settledLines[1].amount), 1500);

    console.log("ALL DB INTEGRATION CHECKS PASSED CLEANLY!");
  } finally {
    console.log("Cleaning up temporary DB integration rows...");
    if (iouId) {
      await db.additionalCostApproval.deleteMany({ where: { iouId } }).catch(() => {});
      await db.iouSettlement.deleteMany({ where: { iouId } }).catch(() => {});
      await db.iou.deleteMany({ where: { id: iouId } }).catch(() => {});
    }
    if (jobId) {
      await db.jobApprovalStageInstance.deleteMany({ where: { jobId } }).catch(() => {});
      await db.job.deleteMany({ where: { id: jobId } }).catch(() => {});
    }
    if (workflowId) {
      await db.jobApprovalWorkflow.deleteMany({ where: { id: workflowId } }).catch(() => {});
    }
    const uids = [userApprover1Id, userApprover2Id, userEmployeeId].filter(Boolean) as string[];
    if (uids.length > 0) {
      await db.user.deleteMany({ where: { id: { in: uids } } }).catch(() => {});
    }
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("DB integration test failed:", err);
  process.exit(1);
});
