/**
 * Prisma seed script — idempotent.
 * Run: npx prisma db seed
 *
 * Seeds:
 *  - Roles: admin, supervisor, employee
 *  - Granular permissions for all 7 modules + customer billing
 *  - Default role permission policies
 *  - Admin user (email + password from .env)
 */
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import {
  PERMISSION_MODULES,
  DEFAULT_ROLE_PERMISSIONS,
} from "../src/lib/permissions";
import { ensureDefaultDepartments, getOrCreatePoSettings } from "../src/lib/po-number";

const prisma = new PrismaClient();

async function main() {
  console.log("🌱 Starting idempotent database seed...");

  // 1. Core ERP Roles
  const adminRole = await prisma.role.upsert({
    where: { name: "admin" },
    update: {
      description: "Full system administration and user management",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.admin as any,
    },
    create: {
      name: "admin",
      description: "Full system administration and user management",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.admin as any,
    },
  });

  const supervisorRole = await prisma.role.upsert({
    where: { name: "supervisor" },
    update: {
      description: "Operations supervision, job review, and invoice processing",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.supervisor as any,
    },
    create: {
      name: "supervisor",
      description: "Operations supervision, job review, and invoice processing",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.supervisor as any,
    },
  });

  const employeeRole = await prisma.role.upsert({
    where: { name: "employee" },
    update: {
      description: "Standard operational access for project quotations and records",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.employee as any,
    },
    create: {
      name: "employee",
      description: "Standard operational access for project quotations and records",
      permissionsData: DEFAULT_ROLE_PERMISSIONS.employee as any,
    },
  });

  console.log("✅ Roles created/updated (admin, supervisor, employee)");

  // 2. Granular Permissions across all modules
  const permissionMap: Record<string, any> = {};
  for (const mod of PERMISSION_MODULES) {
    for (const act of mod.actions) {
      const permKey = `${mod.key}:${act.key}`;
      const permRecord = await prisma.permission.upsert({
        where: {
          action_resource: {
            action: act.key,
            resource: mod.key,
          },
        },
        update: {
          description: act.description,
        },
        create: {
          resource: mod.key,
          action: act.key,
          description: act.description,
        },
      });
      permissionMap[permKey] = permRecord;
    }
  }
  console.log("✅ Granular module permissions seeded");

  // 3. Seed Role Permissions
  const roleMap: Record<string, any> = {
    admin: adminRole,
    supervisor: supervisorRole,
    employee: employeeRole,
  };

  for (const [roleName, policy] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const roleRecord = roleMap[roleName];
    if (!roleRecord) continue;

    for (const [modKey, actions] of Object.entries(policy)) {
      for (const [actKey, isAllowed] of Object.entries(actions || {})) {
        const permRecord = permissionMap[`${modKey}:${actKey}`];
        if (!permRecord) continue;

        await prisma.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId: roleRecord.id,
              permissionId: permRecord.id,
            },
          },
          update: {
            isAllowed: Boolean(isAllowed),
          },
          create: {
            roleId: roleRecord.id,
            permissionId: permRecord.id,
            isAllowed: Boolean(isAllowed),
          },
        });
      }
    }
  }
  console.log("✅ Role permissions matrix populated");

  // 4. Default Admin User
  const adminEmail = process.env.ADMIN_EMAIL ?? "admin@reflecterp.com";
  const adminPassword = process.env.ADMIN_INITIAL_PASSWORD ?? "Admin@12345!";

  const passwordHash = await argon2.hash(adminPassword, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  const adminUser = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      name: "System Administrator",
      isActive: true,
      deletedAt: null,
    },
    create: {
      email: adminEmail,
      name: "System Administrator",
      passwordHash,
      isActive: true,
    },
  });

  // Assign admin role to user
  await prisma.userRole.upsert({
    where: {
      userId_roleId: { userId: adminUser.id, roleId: adminRole.id },
    },
    update: {},
    create: { userId: adminUser.id, roleId: adminRole.id },
  });

  console.log(`✅ Admin user seeded: ${adminEmail}`);

  // 5. Default PO Settings & Departments
  await getOrCreatePoSettings(prisma);
  await ensureDefaultDepartments(prisma);
  console.log("✅ Purchase Order default settings and departments seeded");

  // 6. Default Supplier Payment Settings
  await prisma.supplierPaymentSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      timezone: "Asia/Colombo",
      upcomingReminderDays: [7, 3, 1],
      notifyOnDueToday: true,
      notifyDailyOverdue: true,
      notifyOnPartialPayment: true,
      notifyOnFullPayment: true,
      emailRemindersEnabled: false,
    },
  });
  console.log("✅ Supplier Payment default settings seeded");

  // 7. Default Configurable Multi-Stage Job Approval Workflows (2, 3, 4 Stages)
  const existingWorkflowsCount = await prisma.jobApprovalWorkflow.count();
  if (existingWorkflowsCount === 0) {
    await prisma.jobApprovalWorkflow.create({
      data: {
        id: "wf-2stage-standard",
        name: "Standard 2-Stage Job Approval",
        description: "Default two-stage operational and management quotation sign-off.",
        stageCount: 2,
        isDefault: true,
        isActive: true,
        createdById: adminUser.id,
        updatedById: adminUser.id,
        stages: {
          create: [
            { stageNumber: 1, stageName: "Initial Job Review", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 2, stageName: "Management Approval", assignedApproverId: adminUser.id, isRequired: true },
          ],
        },
      },
    });
    await prisma.jobApprovalWorkflow.create({
      data: {
        id: "wf-3stage-finance",
        name: "3-Stage Technical, Finance & Executive Approval",
        description: "Three-stage sign-off for high-value quotations requiring finance audit.",
        stageCount: 3,
        isDefault: false,
        isActive: true,
        createdById: adminUser.id,
        updatedById: adminUser.id,
        stages: {
          create: [
            { stageNumber: 1, stageName: "Initial Job Review", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 2, stageName: "Finance Verification", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 3, stageName: "Final Executive Sign-Off", assignedApproverId: adminUser.id, isRequired: true },
          ],
        },
      },
    });
    await prisma.jobApprovalWorkflow.create({
      data: {
        id: "wf-4stage-enterprise",
        name: "4-Stage Enterprise Governance Workflow",
        description: "Full four-stage engineering, commercial, finance, and director sign-off.",
        stageCount: 4,
        isDefault: false,
        isActive: true,
        createdById: adminUser.id,
        updatedById: adminUser.id,
        stages: {
          create: [
            { stageNumber: 1, stageName: "Engineering / Scope Review", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 2, stageName: "Operations Verification", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 3, stageName: "Finance Cost Check", assignedApproverId: adminUser.id, isRequired: true },
            { stageNumber: 4, stageName: "Director Final Approval", assignedApproverId: adminUser.id, isRequired: true },
          ],
        },
      },
    });
    console.log("✅ Multi-Stage Job Approval workflows (2, 3, 4 stages) seeded");
  }

  // 8. Default Dynamic Approval Templates across ERP Sections
  const existingDynamicCount = await prisma.approvalTemplate.count();
  if (existingDynamicCount === 0) {
    const starterTemplates = [
      {
        id: "tpl-job-approval-default",
        name: "Job Quotation & Budget Approval",
        moduleKey: "jobs",
        operationKey: "JOB_APPROVAL",
        description: "Multi-stage approval before a Job becomes Approved/Active for POs and Invoices.",
        isDefault: true,
        isActive: true,
        requireApproval: true,
        stages: [
          { stageOrder: 1, stageName: "Initial Job Review", description: "Verify job scope, client info, and BOQ structure" },
          { stageOrder: 2, stageName: "Cost & Budget Verification", description: "Audit category subtotals, margins, and taxes" },
          { stageOrder: 3, stageName: "Final Management Approval", description: "Authorize Job for execution and billing" },
        ],
      },
      {
        id: "tpl-po-approval-default",
        name: "Purchase Order Approval",
        moduleKey: "purchaseOrders",
        operationKey: "PO_APPROVAL",
        description: "Sequential procurement sign-off for submitted Supplier Purchase Orders.",
        isDefault: true,
        isActive: true,
        requireApproval: true,
        stages: [
          { stageOrder: 1, stageName: "Procurement Verification", description: "Check supplier quote and budgeted job item balance" },
          { stageOrder: 2, stageName: "Management PO Authorization", description: "Final authorization prior to PO issuance" },
        ],
      },
      {
        id: "tpl-additional-cost-default",
        name: "Additional Cost Overrun Approval",
        moduleKey: "additionalApprovals",
        operationKey: "ADDITIONAL_COST_APPROVAL",
        description: "Multi-stage authorization for IOU settlement expenses exceeding approved IOU caps.",
        isDefault: true,
        isActive: true,
        requireApproval: true,
        stages: [
          { stageOrder: 1, stageName: "Operations Overrun Check", description: "Review justification and receipt proof" },
          { stageOrder: 2, stageName: "Finance Overrun Sign-Off", description: "Authorize excess spend impact cleanly" },
        ],
      },
      {
        id: "tpl-iou-approval-configurable",
        name: "IOU Advance Approval (Optional Multi-Stage)",
        moduleKey: "ious",
        operationKey: "IOU_APPROVAL",
        description: "Enable requireApproval to route IOU advance requests through custom stages.",
        isDefault: true,
        isActive: false,
        requireApproval: false,
        stages: [
          { stageOrder: 1, stageName: "Project Supervisor Check", description: "Confirm field material requirement" },
          { stageOrder: 2, stageName: "Cash Release Approval", description: "Authorize cash advance limit" },
        ],
      },
      {
        id: "tpl-iou-settlement-configurable",
        name: "IOU Settlement Approval (Optional Multi-Stage)",
        moduleKey: "iouSettlements",
        operationKey: "IOU_SETTLEMENT_APPROVAL",
        description: "Enable to require multi-stage sign-off before settlement expenses post to P&L.",
        isDefault: true,
        isActive: false,
        requireApproval: false,
        stages: [
          { stageOrder: 1, stageName: "Receipt & Bill Verification", description: "Match physical receipts against lines" },
          { stageOrder: 2, stageName: "Finance Posting Approval", description: "Post verified expenses into Job P&L" },
        ],
      },
      {
        id: "tpl-supplier-invoice-configurable",
        name: "Supplier Invoice Verification (Optional Gate)",
        moduleKey: "supplierInvoices",
        operationKey: "SUPPLIER_INVOICE_APPROVAL",
        description: "Optional verification workflow for recorded supplier invoices.",
        isDefault: true,
        isActive: false,
        requireApproval: false,
        stages: [
          { stageOrder: 1, stageName: "PO & Delivery Match", description: "Verify billed quantities and unit prices" },
          { stageOrder: 2, stageName: "Accounts Payable Approval", description: "Approve supplier liability for payment" },
        ],
      },
      {
        id: "tpl-supplier-payment-configurable",
        name: "Supplier Payment Authorization (Optional Gate)",
        moduleKey: "supplierPayments",
        operationKey: "SUPPLIER_PAYMENT_APPROVAL",
        description: "Optional multi-stage treasury release workflow for supplier disbursements.",
        isDefault: true,
        isActive: false,
        requireApproval: false,
        stages: [
          { stageOrder: 1, stageName: "Finance Voucher Check", description: "Verify invoice balance and cheque/transfer ref" },
          { stageOrder: 2, stageName: "Treasury Release", description: "Authorize outbound supplier payment" },
        ],
      },
    ];

    for (const tpl of starterTemplates) {
      await prisma.approvalTemplate.create({
        data: {
          id: tpl.id,
          name: tpl.name,
          moduleKey: tpl.moduleKey,
          operationKey: tpl.operationKey,
          description: tpl.description,
          isDefault: tpl.isDefault,
          isActive: tpl.isActive,
          requireApproval: tpl.requireApproval,
          createdById: adminUser.id,
          updatedById: adminUser.id,
          stages: {
            create: tpl.stages.map((st) => ({
              stageOrder: st.stageOrder,
              stageName: st.stageName,
              description: st.description,
              approvalRule: "ANY_ONE",
              isActive: true,
              approvers: {
                create: [{ userId: adminUser.id, isRequired: true }],
              },
            })),
          },
        },
      });
    }
    console.log("✅ Dynamic cross-module Approval Templates seeded");
  }

  console.log("🎉 Seed finished successfully!");
}

main()
  .catch((e) => {
    console.error("❌ Seed failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
