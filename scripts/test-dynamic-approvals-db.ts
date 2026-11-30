import assert from "node:assert/strict";
import { getPrisma } from "../src/lib/prisma";
import {
  startApprovalWorkflowTx,
  executeApprovalWorkflowActionTx,
} from "../src/lib/approval-engine";

async function expectThrowsStatus(fn: () => Promise<any>, expectedStatus: number, label: string) {
  let caught: any = null;
  try {
    await fn();
  } catch (err: any) {
    caught = err;
  }
  assert.ok(caught, `Expected error (${label}) but succeeded`);
  assert.equal(
    caught.status,
    expectedStatus,
    `Expected HTTP status ${expectedStatus} for "${label}", got ${caught.status}: ${caught.message}`
  );
}

async function main() {
  const db = getPrisma();
  const suffix = `DYNTST-${Date.now()}`;
  console.log(`\n=== Dynamic Approval Engine DB Integration Tests (${suffix}) ===`);

  const createdUserIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdWorkflowIds: string[] = [];
  const createdJobIds: string[] = [];

  try {
    // 1. Seed 4 test users (Approver A, Approver B, Approver C, Unassigned Admin User)
    const adminRole = await db.role.findFirst({
      where: { name: { equals: "Admin", mode: "insensitive" } },
    });
    assert.ok(adminRole, "Admin role must exist in DB");

    const createTestUser = async (tag: string) => {
      const u = await db.user.create({
        data: {
          name: `Test ${tag} ${suffix}`,
          email: `${tag.toLowerCase()}-${suffix}@example.local`,
          passwordHash: "not-used-in-db-test",
          isActive: true,
          roles: { create: [{ roleId: adminRole.id }] },
        },
      });
      createdUserIds.push(u.id);
      return u;
    };

    const approverA = await createTestUser("ApproverA");
    const approverB = await createTestUser("ApproverB");
    const approverC = await createTestUser("ApproverC");
    const unassignedAdmin = await createTestUser("UnassignedAdmin");
    const submitter = await createTestUser("Submitter");

    // 2. Create a 5-stage Job template (exceeding legacy 2/3/4 stage counts!) & a 2-stage PO template
    const tpl5Stages = await db.approvalTemplate.create({
      data: {
        name: `5-Stage Job Test Template ${suffix}`,
        moduleKey: "jobs",
        operationKey: "JOB_APPROVAL",
        isActive: true,
        isDefault: false,
        requireApproval: true,
        createdById: submitter.id,
        stages: {
          create: [
            {
              stageOrder: 1,
              stageName: "Stage 1 - PM",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverA.id }, { userId: approverB.id }] },
            },
            {
              stageOrder: 2,
              stageName: "Stage 2 - Dual Finance Signoff",
              approvalRule: "ALL_REQUIRED",
              approvers: { create: [{ userId: approverA.id }, { userId: approverB.id }] },
            },
            {
              stageOrder: 3,
              stageName: "Stage 3 - Operations",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverC.id }] },
            },
            {
              stageOrder: 4,
              stageName: "Stage 4 - Compliance",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverB.id }] },
            },
            {
              stageOrder: 5,
              stageName: "Stage 5 - Executive",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverC.id }] },
            },
          ],
        },
      },
      include: { stages: true },
    });
    createdTemplateIds.push(tpl5Stages.id);

    const tpl2Po = await db.approvalTemplate.create({
      data: {
        name: `2-Stage PO Test Template ${suffix}`,
        moduleKey: "purchaseOrders",
        operationKey: "PO_APPROVAL",
        isActive: true,
        isDefault: false,
        requireApproval: true,
        createdById: submitter.id,
        stages: {
          create: [
            {
              stageOrder: 1,
              stageName: "Procurement Verify",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverA.id }] },
            },
            {
              stageOrder: 2,
              stageName: "Director Final PO Signoff",
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: approverB.id }] },
            },
          ],
        },
      },
      include: { stages: true },
    });
    createdTemplateIds.push(tpl2Po.id);
    assert.notEqual(
      tpl5Stages.stages.length,
      tpl2Po.stages.length,
      "Different ERP sections support completely different dynamic stage counts"
    );

    // 3. Create Job and start 5-stage workflow Cycle 1
    const testJob = await db.job.create({
      data: {
        jobCode: `J-${suffix.slice(-8)}`,
        name: `Test Dynamic Approval Job ${suffix}`,
        date: "2026-11-29",
        status: "PENDING_APPROVAL",
        submittedById: submitter.id,
        totalCost: 50000,
        grandTotal: 50000,
      },
    });
    createdJobIds.push(testJob.id);

    const wf1 = await db.$transaction(async (tx) =>
      startApprovalWorkflowTx(tx, {
        moduleKey: "jobs",
        operationKey: "JOB_APPROVAL",
        recordId: testJob.id,
        recordReference: testJob.jobCode!,
        recordTitle: testJob.name,
        jobId: testJob.id,
        submittedById: submitter.id,
        preferredTemplateId: tpl5Stages.id,
      })
    );
    assert.ok(wf1, "5-stage workflow should initialize cleanly");
    createdWorkflowIds.push(wf1.id);
    assert.equal(wf1.totalStages, 5);
    assert.equal(wf1.stages[0].status, "PENDING");
    assert.equal(wf1.stages[1].status, "WAITING");
    assert.equal(wf1.stages[4].status, "WAITING");

    // Verify deduplicated Stage 1 pending notifications sent to approverA and approverB
    const s1Notifs = await db.notification.findMany({
      where: { approvalWorkflowId: wf1.id, category: "APPROVAL_WORKFLOW" },
    });
    assert.equal(s1Notifs.length, 2, "Stage 1 notifications should reach both assigned approvers");

    // 4. Test strict authorization: unassignedAdmin (with full Admin role!) must get 403
    await expectThrowsStatus(
      () =>
        db.$transaction((tx) =>
          executeApprovalWorkflowActionTx(tx, {
            workflowId: wf1.id,
            actorUserId: unassignedAdmin.id,
            action: "APPROVE",
          })
        ),
      403,
      "Unassigned admin blocked from approving Stage 1"
    );

    // 5. Test sequential order enforcement: cannot approve Stage 2 while Stage 1 is PENDING
    await expectThrowsStatus(
      () =>
        db.$transaction((tx) =>
          executeApprovalWorkflowActionTx(tx, {
            workflowId: wf1.id,
            actorUserId: approverA.id,
            action: "APPROVE",
            expectedStageOrder: 2,
          })
        ),
      422,
      "Out-of-order Stage 2 blocked while Stage 1 pending"
    );

    // 6. Test concurrent Stage 1 race on ANY_ONE (approverA vs approverB simultaneously)
    const [race1, race2] = await Promise.allSettled([
      db.$transaction((tx) =>
        executeApprovalWorkflowActionTx(tx, {
          workflowId: wf1.id,
          actorUserId: approverA.id,
          action: "APPROVE",
          expectedStageOrder: 1,
        })
      ),
      db.$transaction((tx) =>
        executeApprovalWorkflowActionTx(tx, {
          workflowId: wf1.id,
          actorUserId: approverB.id,
          action: "APPROVE",
          expectedStageOrder: 1,
        })
      ),
    ]);
    const raceSuccessCount =
      (race1.status === "fulfilled" ? 1 : 0) + (race2.status === "fulfilled" ? 1 : 0);
    assert.equal(
      raceSuccessCount,
      1,
      "PostgreSQL FOR UPDATE row lock ensures only ONE concurrent ANY_ONE approval succeeds for Stage 1"
    );

    // Job must STILL be PENDING_APPROVAL after Stage 1 completes
    const jobAfterS1 = await db.job.findUnique({ where: { id: testJob.id } });
    assert.equal(jobAfterS1?.status, "PENDING_APPROVAL");

    // 7. Stage 2 ALL_REQUIRED: first approver leaves stage PENDING, duplicate blocked with 409, second completes
    const s2First = await db.$transaction((tx) =>
      executeApprovalWorkflowActionTx(tx, {
        workflowId: wf1.id,
        actorUserId: approverA.id,
        action: "APPROVE",
        expectedStageOrder: 2,
      })
    );
    assert.equal(s2First.stageCompleted, false);
    assert.equal(s2First.workflow.currentStageOrder, 2);

    await expectThrowsStatus(
      () =>
        db.$transaction((tx) =>
          executeApprovalWorkflowActionTx(tx, {
            workflowId: wf1.id,
            actorUserId: approverA.id,
            action: "APPROVE",
            expectedStageOrder: 2,
          })
        ),
      409,
      "Duplicate ALL_REQUIRED approval by same user blocked"
    );

    const s2Second = await db.$transaction((tx) =>
      executeApprovalWorkflowActionTx(tx, {
        workflowId: wf1.id,
        actorUserId: approverB.id,
        action: "APPROVE",
        expectedStageOrder: 2,
      })
    );
    assert.equal(s2Second.stageCompleted, true);
    assert.equal(s2Second.workflow.currentStageOrder, 3);

    // 8. Edit tpl5Stages (rename & add 6th stage) WHILE wf1 is IN_PROGRESS -> snapshot integrity check!
    await db.$transaction(async (tx) => {
      await tx.approvalTemplateStage.deleteMany({ where: { templateId: tpl5Stages.id } });
      await tx.approvalTemplate.update({
        where: { id: tpl5Stages.id },
        data: {
          name: `Edited Template Name ${suffix}`,
          stages: {
            create: Array.from({ length: 6 }, (_, i) => ({
              stageOrder: i + 1,
              stageName: `Edited Stage ${i + 1}`,
              approvalRule: "ANY_ONE",
              approvers: { create: [{ userId: unassignedAdmin.id }] },
            })),
          },
        },
      });
    });

    const wf1SnapshotCheck = await db.approvalWorkflow.findUnique({
      where: { id: wf1.id },
      include: { stages: true },
    });
    assert.equal(
      wf1SnapshotCheck?.totalStages,
      5,
      "Editing template MUST NOT alter running workflow stage count"
    );
    assert.equal(
      wf1SnapshotCheck?.stages.length,
      5,
      "Running workflow retains its exact 5 immutable stage snapshots"
    );

    // 9. Reject at Stage 3 -> workflow halts, stages 4 & 5 become SUPERSEDED, Job becomes REJECTED
    const s3Reject = await db.$transaction((tx) =>
      executeApprovalWorkflowActionTx(tx, {
        workflowId: wf1.id,
        actorUserId: approverC.id,
        action: "REJECT",
        comment: "Missing compliance certificates",
      })
    );
    assert.equal(s3Reject.rejected, true);
    assert.equal(s3Reject.workflow.status, "REJECTED");
    assert.equal(
      s3Reject.workflow.stages.find((s: any) => s.stageOrder === 4)?.status,
      "SUPERSEDED"
    );
    assert.equal(
      s3Reject.workflow.stages.find((s: any) => s.stageOrder === 5)?.status,
      "SUPERSEDED"
    );

    const jobAfterReject = await db.job.findUnique({ where: { id: testJob.id } });
    assert.equal(jobAfterReject?.status, "REJECTED");

    // 10. Resubmit with edited 6-stage template -> Cycle 2 starts cleanly, Cycle 1 history preserved!
    const wf2 = await db.$transaction((tx) =>
      startApprovalWorkflowTx(tx, {
        moduleKey: "jobs",
        operationKey: "JOB_APPROVAL",
        recordId: testJob.id,
        recordReference: testJob.jobCode!,
        recordTitle: testJob.name,
        jobId: testJob.id,
        submittedById: submitter.id,
        preferredTemplateId: tpl5Stages.id,
        comment: "Resubmitted with certificates attached",
      })
    );
    assert.ok(wf2);
    createdWorkflowIds.push(wf2.id);
    assert.equal(wf2.cycleNumber, 2);
    assert.equal(wf2.totalStages, 6);

    // Approve all 6 stages of Cycle 2 -> Job becomes APPROVED ONLY after Stage 6!
    for (let st = 1; st <= 6; st++) {
      const res = await db.$transaction((tx) =>
        executeApprovalWorkflowActionTx(tx, {
          workflowId: wf2.id,
          actorUserId: unassignedAdmin.id,
          action: "APPROVE",
          expectedStageOrder: st,
        })
      );
      if (st < 6) {
        assert.equal(res.workflowCompleted, false);
        const jMid = await db.job.findUnique({ where: { id: testJob.id } });
        assert.notEqual(jMid?.status, "APPROVED", `Job must not be APPROVED before final stage (st=${st})`);
      } else {
        assert.equal(res.workflowCompleted, true);
        assert.equal(res.workflow.status, "APPROVED");
      }
    }

    const jobAfterFinal = await db.job.findUnique({ where: { id: testJob.id } });
    assert.equal(jobAfterFinal?.status, "APPROVED");

    // Cycle 1 history remains intact alongside Cycle 2!
    const allCycles = await db.approvalWorkflow.findMany({
      where: { moduleKey: "jobs", operationKey: "JOB_APPROVAL", recordId: testJob.id },
      orderBy: { cycleNumber: "asc" },
    });
    assert.equal(allCycles.length, 2);
    assert.equal(allCycles[0].status, "REJECTED");
    assert.equal(allCycles[1].status, "APPROVED");

    console.log("PASS: All Dynamic Approval Stages & Workflows DB assertions passed cleanly!");
  } finally {
    // Cleanup test records safely
    if (createdWorkflowIds.length > 0) {
      await db.notification.deleteMany({
        where: { approvalWorkflowId: { in: createdWorkflowIds } },
      });
      await db.approvalWorkflow.deleteMany({
        where: { id: { in: createdWorkflowIds } },
      });
    }
    if (createdJobIds.length > 0) {
      await db.jobApproval.deleteMany({ where: { jobId: { in: createdJobIds } } });
      await db.job.deleteMany({ where: { id: { in: createdJobIds } } });
    }
    if (createdTemplateIds.length > 0) {
      await db.approvalTemplate.deleteMany({
        where: { id: { in: createdTemplateIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await db.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
  });
