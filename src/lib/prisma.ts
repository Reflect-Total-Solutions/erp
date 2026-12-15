/**
 * Prisma client singleton — safe for Next.js hot-reload and Turbopack bundling.
 * NOTE: Keep ZERO Node-only built-in imports (`node:module`, `node:fs`, etc.)
 * because shared modules (e.g. permissions helpers) may be evaluated in client bundles.
 */
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaLastRefreshAttemptMs?: number;
  prismaStaleWarningLogged?: boolean;
};

function createFreshPrismaClientInstance(): PrismaClient {
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => any })
      ?.getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("module");
      const pathMod = getBuiltin("path");
      if (mod?.createRequire) {
        const anchor = pathMod ? pathMod.join(process.cwd(), "package.json") : `${process.cwd()}/package.json`;
        const req = mod.createRequire(anchor);
        if (req?.cache) {
          for (const key of Object.keys(req.cache)) {
            if (
              key.includes("@prisma\\client") ||
              key.includes("@prisma/client") ||
              key.includes(".prisma\\client") ||
              key.includes(".prisma/client")
            ) {
              delete req.cache[key];
            }
          }
        }
        const pkg = req("@prisma/client");
        if (pkg?.PrismaClient) {
          return new pkg.PrismaClient({ log: ["error"] });
        }
      }
    }
  } catch {
    // Fallback to static PrismaClient import if runtime module reload is unavailable
  }
  return new PrismaClient({
    log: ["error"],
  });
}

export function hasModelField(anyClient: any, modelName: string, fieldName: string): boolean {
  const fields = anyClient?._runtimeDataModel?.models?.[modelName]?.fields;
  if (!Array.isArray(fields)) return true; // If runtime DMMF metadata is unavailable, avoid false negatives
  return fields.some((f: any) => f?.name === fieldName || f?.dbName === fieldName);
}

export function supportsIouRequestedComponents(client: unknown): boolean {
  const anyClient = client as any;
  if (!anyClient || !anyClient.iouRequestedComponent) return false;
  return hasModelField(anyClient, "Iou", "requestedComponents");
}

export function isStalePrismaClient(client: PrismaClient | undefined): boolean {
  if (!client) return true;
  const anyClient = client as any;
  if (
    !anyClient.supplierInvoice ||
    !anyClient.purchaseOrder ||
    !anyClient.purchaseOrderSettings ||
    !anyClient.supplierPayment ||
    !anyClient.supplierPaymentAuditLog ||
    !anyClient.supplierPaymentSettings ||
    !anyClient.notification ||
    !anyClient.jobAdditionalExpense ||
    !anyClient.jobAdditionalExpenseAuditLog ||
    !anyClient.iou ||
    !anyClient.iouRequestedComponent ||
    !anyClient.iouSettlement ||
    !anyClient.iouSettlementExpenseItem ||
    !anyClient.iouSettlementAttachment ||
    !anyClient.iouReturn ||
    !anyClient.iouReimbursement ||
    !anyClient.employeeReimbursement ||
    !anyClient.employeeReimbursementPayment ||
    !anyClient.clientPo ||
    !anyClient.clientPoAuditLog ||
    !anyClient.additionalCostApproval ||
    !anyClient.additionalCostApprovalHistory ||
    !anyClient.jobApprovalWorkflow ||
    !anyClient.jobApprovalWorkflowStage ||
    !anyClient.jobApprovalStageInstance ||
    !anyClient.approvalTemplate ||
    !anyClient.approvalTemplateStage ||
    !anyClient.approvalTemplateStageApprover ||
    !anyClient.approvalWorkflow ||
    !anyClient.approvalWorkflowStage ||
    !anyClient.approvalWorkflowApprover ||
    !anyClient.approvalActionHistory ||
    !anyClient.iouSettlementExpenseApprovalHistory
  ) {
    return true;
  }
  if (anyClient.purchaseOrderDelivery || anyClient.purchaseOrderDeliveryItem) {
    return true;
  }
  if (
    hasModelField(anyClient, "PurchaseOrder", "deliveryStatus") ||
    hasModelField(anyClient, "PurchaseOrder", "delivery_status")
  ) {
    return true;
  }
  if (
    !hasModelField(anyClient, "SupplierInvoice", "budgetOverrideUsed") ||
    !hasModelField(anyClient, "SupplierInvoice", "paymentDueDate") ||
    !hasModelField(anyClient, "SupplierInvoice", "paymentStatus") ||
    !hasModelField(anyClient, "SupplierInvoice", "paidAmount") ||
    !hasModelField(anyClient, "Iou", "requestedComponents") ||
    !hasModelField(anyClient, "IouRequestedComponent", "requestedAmount") ||
    !hasModelField(anyClient, "IouRequestedComponent", "approvedAmount") ||
    !hasModelField(anyClient, "IouRequestedComponent", "issuedAmount") ||
    !hasModelField(anyClient, "IouSettlement", "approvedExpenseAmount") ||
    !hasModelField(anyClient, "IouSettlementExpenseItem", "approvalStatus") ||
    !hasModelField(anyClient, "EmployeeReimbursement", "actualFundIssued") ||
    !hasModelField(anyClient, "Job", "approvalWorkflowId") ||
    !hasModelField(anyClient, "Job", "currentApprovalStage")
  ) {
    return true;
  }
  if (
    !hasModelField(anyClient, "SupplierInvoiceItem", "jobCostItemId") ||
    !hasModelField(anyClient, "SupplierInvoiceItem", "jobCostCategoryName") ||
    !hasModelField(anyClient, "SupplierInvoiceItem", "originalJobAmount") ||
    !hasModelField(anyClient, "SupplierInvoiceItem", "unit") ||
    !hasModelField(anyClient, "SupplierInvoiceItem", "unitRate") ||
    !hasModelField(anyClient, "SupplierInvoiceItem", "isAdditionalItem")
  ) {
    return true;
  }
  return false;
}

/**
 * Returns the active PrismaClient singleton.
 * Never disconnects an active engine in a loop; attempts single replacement if globalThis
 * holds a stale client from an earlier schema, and falls back gracefully with one warning
 * if the running Node process still has an older `@prisma/client` module cached.
 */
export function getPrisma(): PrismaClient {
  if (typeof window !== "undefined") {
    return undefined as unknown as PrismaClient;
  }

  if (!globalForPrisma.prisma) {
    const initialClient = new PrismaClient({
      log: ["error"],
    });
    if (process.env.NODE_ENV !== "production" && isStalePrismaClient(initialClient)) {
      const reloaded = createFreshPrismaClientInstance();
      if (!isStalePrismaClient(reloaded)) {
        void initialClient.$disconnect().catch(() => {});
        globalForPrisma.prisma = reloaded;
        return globalForPrisma.prisma;
      }
      void reloaded.$disconnect().catch(() => {});
    }
    globalForPrisma.prisma = initialClient;
    return globalForPrisma.prisma;
  }

  if (process.env.NODE_ENV !== "production" && isStalePrismaClient(globalForPrisma.prisma)) {
    const now = Date.now();
    const lastAttempt = globalForPrisma.prismaLastRefreshAttemptMs || 0;
    if (now - lastAttempt > 5000) {
      globalForPrisma.prismaLastRefreshAttemptMs = now;
      const candidate = createFreshPrismaClientInstance();
      // Replace global singleton only if the newly instantiated client actually has the new delegates
      if (!isStalePrismaClient(candidate)) {
        const staleOld = globalForPrisma.prisma;
        globalForPrisma.prisma = candidate;
        globalForPrisma.prismaStaleWarningLogged = false;
        void staleOld.$disconnect().catch(() => {});
      } else {
        // Dispose temporary candidate silently if disk generation has not finished yet
        void candidate.$disconnect().catch(() => {});
        if (!globalForPrisma.prismaStaleWarningLogged) {
          globalForPrisma.prismaStaleWarningLogged = true;
          console.warn(
            "[Prisma] Cached @prisma/client is out of sync with prisma/schema.prisma. Run `npx prisma generate` and restart `npm run dev` to load regenerated Prisma Client models."
          );
        }
      }
    } else if (!globalForPrisma.prismaStaleWarningLogged) {
      globalForPrisma.prismaStaleWarningLogged = true;
      console.warn(
        "[Prisma] Cached @prisma/client is out of sync with prisma/schema.prisma. Run `npx prisma generate` and restart `npm run dev` to load regenerated Prisma Client models."
      );
    }
  }

  return globalForPrisma.prisma;
}

/**
 * Proxy wrapper so `import { prisma } from "@/lib/prisma"` always resolves dynamically
 * against the active singleton without disconnecting engines or breaking browser bundles.
 */
const serverPrismaProxy =
  typeof window === "undefined"
    ? new Proxy({} as PrismaClient, {
        get(_target, prop, _receiver) {
          const client = getPrisma() as any;
          if (!client) return undefined;
          const value = Reflect.get(client, prop, client);
          return typeof value === "function" ? value.bind(client) : value;
        },
        set(_target, prop, value) {
          const client = getPrisma() as any;
          if (!client) return false;
          return Reflect.set(client, prop, value);
        },
        has(_target, prop) {
          const client = getPrisma() as any;
          return client ? prop in client : false;
        },
        ownKeys() {
          const client = getPrisma() as any;
          return client ? Reflect.ownKeys(client) : [];
        },
      })
    : (undefined as unknown as PrismaClient);

export const prisma: PrismaClient = serverPrismaProxy;
