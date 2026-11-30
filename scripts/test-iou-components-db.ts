import "dotenv/config";
import assert from "node:assert/strict";
import { getPrisma } from "../src/lib/prisma";
import { validateSelectedJobComponentIds } from "../src/lib/iou-calculations";
import { getJobCostItemsWithSettlementStatus, serializeIou } from "../src/lib/iou-helpers";

/**
 * Live local PostgreSQL verification for Individual Job Component Selection in IOU Requests.
 * Creates temporary isolated test records, verifies persistence & cross-job guards,
 * confirms Job quotation baseline remains untouched, and cleans up every test record.
 */
async function main() {
  const prisma = getPrisma();
  const suffix = Date.now();
  let userId = "";
  let job1Id = "";
  let job2Id = "";
  let iouId = "";

  try {
    const existingUser = await prisma.user.findFirst({
      where: { deletedAt: null, isActive: true },
      select: { id: true },
    });
    assert.ok(existingUser, "Expected at least one active seeded User in local DB.");
    userId = existingUser.id;

    // 1. Create two Approved Jobs with Categories and Cost Items
    const job1 = await prisma.job.create({
      data: {
        jobCode: `TEST-IOU-J1-${suffix}`,
        name: "Test Office Interior Components",
        date: "2026-11-29",
        clientName: "Test Client A",
        status: "APPROVED",
        totalCost: "47500.00",
        grandTotal: "60000.00",
        submittedById: userId,
        costCategories: {
          create: [
            {
              name: "Materials",
              sortOrder: 1,
              subtotal: "27500.00",
            },
            {
              name: "Electrical",
              sortOrder: 2,
              subtotal: "20000.00",
            },
          ],
        },
      },
      include: { costCategories: true },
    });
    job1Id = job1.id;

    const catMat = job1.costCategories.find((c) => c.name === "Materials")!;
    const catElec = job1.costCategories.find((c) => c.name === "Electrical")!;

    const ciPlywood = await prisma.jobCostItem.create({
      data: {
        jobId: job1.id,
        categoryId: catMat.id,
        itemNumber: 1,
        description: "Plywood",
        rcNrc: "RC",
        quantity: "10.0000",
        rate: "2500.00",
        totalCost: "25000.00",
        sortOrder: 1,
      },
    });
    const ciNails = await prisma.jobCostItem.create({
      data: {
        jobId: job1.id,
        categoryId: catMat.id,
        itemNumber: 2,
        description: "Nails",
        rcNrc: "RC",
        quantity: "5.0000",
        rate: "500.00",
        totalCost: "2500.00",
        sortOrder: 2,
      },
    });
    const ciWires = await prisma.jobCostItem.create({
      data: {
        jobId: job1.id,
        categoryId: catElec.id,
        itemNumber: 3,
        description: "Electrical Wires",
        rcNrc: "NRC",
        quantity: "100.0000",
        rate: "200.00",
        totalCost: "20000.00",
        sortOrder: 3,
      },
    });

    const job2 = await prisma.job.create({
      data: {
        jobCode: `TEST-IOU-J2-${suffix}`,
        name: "Test Secondary Job",
        date: "2026-11-29",
        status: "APPROVED",
        totalCost: "10000.00",
        grandTotal: "15000.00",
        submittedById: userId,
        costCategories: {
          create: { name: "Plumbing", sortOrder: 1, subtotal: "10000.00" },
        },
      },
      include: { costCategories: true },
    });
    job2Id = job2.id;

    const ciPipe = await prisma.jobCostItem.create({
      data: {
        jobId: job2.id,
        categoryId: job2.costCategories[0].id,
        itemNumber: 1,
        description: "PVC Pipes",
        rcNrc: "RC",
        quantity: "10.0000",
        rate: "1000.00",
        totalCost: "10000.00",
        sortOrder: 1,
      },
    });

    // 2. Verify retrieving components for Job 1 returns all 2 categories & 3 items
    const loadedJob1 = await getJobCostItemsWithSettlementStatus(job1.id, null, prisma);
    assert.ok(loadedJob1);
    assert.equal(loadedJob1.categories.length, 2);
    assert.equal(loadedJob1.itemsById.size, 3);

    // 3. Reject cross-job component and empty selection on Job 1
    const j1CostItems = await prisma.jobCostItem.findMany({
      where: { jobId: job1.id },
      include: { category: { select: { id: true, name: true } } },
    });
    const crossCheck = validateSelectedJobComponentIds({
      selectedCostItemIds: [ciPlywood.id, ciPipe.id],
      jobCostItems: j1CostItems,
    });
    assert.equal(crossCheck.valid, false);

    const emptyCheck = validateSelectedJobComponentIds({
      selectedCostItemIds: [],
      jobCostItems: j1CostItems,
    });
    assert.equal(emptyCheck.valid, false);

    // 4. Create IOU with multi-category selection (Plywood + Electrical Wires) and custom requested amount (32,000 vs 45,000 est.)
    const validMulti = validateSelectedJobComponentIds({
      selectedCostItemIds: [ciPlywood.id, ciWires.id],
      jobCostItems: j1CostItems,
    });
    assert.equal(validMulti.valid, true);
    if (!validMulti.valid) throw new Error("Expected valid selection");

    const iou = await (prisma.iou as any).create({
      data: {
        iouNumber: `TEST-IOU-${suffix}`,
        jobId: job1.id,
        requestedById: userId,
        iouDate: new Date("2026-11-29T00:00:00.000Z"),
        purpose: "Purchase plywood and wiring for Test Office",
        amountRequested: "32000.00",
        status: "DRAFT",
        createdById: userId,
        requestedComponents: {
          create: validMulti.items.map((comp) => ({
            jobId: job1.id,
            jobCostCategoryId: comp.categoryId || null,
            jobCostItemId: comp.id,
            categoryName: comp.category?.name || "General Cost Items",
            itemNumber: comp.itemNumber ?? null,
            itemDescription: comp.description,
            rcNrc: comp.rcNrc || null,
            estimatedQuantity: comp.quantity,
            estimatedRate: comp.rate,
            estimatedTotalCost: comp.totalCost,
          })),
        },
      },
      include: {
        job: true,
        requestedBy: true,
        requestedComponents: {
          orderBy: { itemNumber: "asc" },
          include: {
            jobCostCategory: true,
            jobCostItem: true,
          },
        },
      },
    });
    iouId = iou.id;

    // 5. Re-fetch & serialize -> verify persisted relations
    const fetched = serializeIou(iou);
    assert.equal(fetched.requestedComponents.length, 2);
    assert.equal(fetched.requestedComponents[0].categoryName, "Materials");
    assert.equal(fetched.requestedComponents[0].itemDescription, "Plywood");
    assert.equal(fetched.requestedComponents[0].jobCostItemId, ciPlywood.id);
    assert.equal(fetched.requestedComponents[1].categoryName, "Electrical");
    assert.equal(fetched.requestedComponents[1].itemDescription, "Electrical Wires");
    assert.equal(fetched.requestedComponents[1].jobCostItemId, ciWires.id);
    assert.equal(fetched.amountRequested, 32000);

    // 6. Verify original Job quotation cost items & totals remained completely untouched
    const reloadedPlywood = await prisma.jobCostItem.findUnique({ where: { id: ciPlywood.id } });
    const reloadedJob1 = await prisma.job.findUnique({ where: { id: job1.id } });
    assert.equal(Number(reloadedPlywood?.totalCost), 25000);
    assert.equal(Number(reloadedJob1?.totalCost), 47500);
    assert.equal(ciNails.id !== ciPlywood.id, true);

    // 7. Simulate Job change on edit: replace Job 1 components with Job 2's PVC Pipes
    await prisma.$transaction(async (tx) => {
      await (tx.iouRequestedComponent as any).deleteMany({ where: { iouId } });
      await (tx.iouRequestedComponent as any).create({
        data: {
          iouId,
          jobId: job2.id,
          jobCostCategoryId: job2.costCategories[0].id,
          jobCostItemId: ciPipe.id,
          categoryName: "Plumbing",
          itemNumber: 1,
          itemDescription: "PVC Pipes",
          rcNrc: "RC",
          estimatedQuantity: ciPipe.quantity,
          estimatedRate: ciPipe.rate,
          estimatedTotalCost: ciPipe.totalCost,
        },
      });
      await (tx.iou as any).update({
        where: { id: iouId },
        data: { jobId: job2.id },
      });
    });

    const afterJobChange = await (prisma.iou as any).findUnique({
      where: { id: iouId },
      include: { requestedComponents: true },
    });
    assert.equal(afterJobChange.jobId, job2.id);
    assert.equal(afterJobChange.requestedComponents.length, 1);
    assert.equal(afterJobChange.requestedComponents[0].jobCostItemId, ciPipe.id);

    console.log("✅ Live PostgreSQL IOU component selection persistence test PASSED (all assertions green).");
  } finally {
    // Cleanup temporary test rows cleanly
    if (iouId) {
      await (prisma.iouRequestedComponent as any).deleteMany({ where: { iouId } });
      await (prisma.iou as any).deleteMany({ where: { id: iouId } });
    }
    if (job1Id) {
      await prisma.jobCostItem.deleteMany({ where: { jobId: job1Id } });
      await prisma.jobCostCategory.deleteMany({ where: { jobId: job1Id } });
      await prisma.job.deleteMany({ where: { id: job1Id } });
    }
    if (job2Id) {
      await prisma.jobCostItem.deleteMany({ where: { jobId: job2Id } });
      await prisma.jobCostCategory.deleteMany({ where: { jobId: job2Id } });
      await prisma.job.deleteMany({ where: { id: job2Id } });
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ Live DB test failed:", err);
  process.exit(1);
});
