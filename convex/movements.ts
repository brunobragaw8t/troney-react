import { getAuthUserId } from "@convex-dev/auth/server";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { requireAuth } from "./auth";

const movementArgs = {
  walletIdSource: v.optional(v.id("wallets")),
  walletIdTarget: v.optional(v.id("wallets")),
  title: v.string(),
  value: v.number(),
  date: v.string(),
};

type MovementFields = {
  walletIdSource?: Id<"wallets">;
  walletIdTarget?: Id<"wallets">;
  title: string;
  value: number;
  date: string;
};

function validateMovement(fields: MovementFields): MovementFields {
  const title = fields.title.trim();
  if (title.length < 1 || title.length > 100) {
    throw new ConvexError("Title must be between 1 and 100 characters");
  }

  if (fields.value <= 0) throw new ConvexError("Value must be greater than 0");

  if (
    fields.walletIdSource &&
    fields.walletIdTarget &&
    fields.walletIdSource === fields.walletIdTarget
  ) {
    throw new ConvexError("Source and target wallets must be different");
  }

  return { ...fields, title };
}

async function createMovementForUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  fields: MovementFields,
) {
  const movement = validateMovement(fields);

  if (movement.walletIdSource) {
    const sourceWallet = await ctx.db.get(movement.walletIdSource);
    if (!sourceWallet || sourceWallet.userId !== userId) {
      throw new ConvexError("Source wallet not found");
    }
    await ctx.db.patch(movement.walletIdSource, {
      balance: sourceWallet.balance - movement.value,
    });
  }

  if (movement.walletIdTarget) {
    const targetWallet = await ctx.db.get(movement.walletIdTarget);
    if (!targetWallet || targetWallet.userId !== userId) {
      throw new ConvexError("Target wallet not found");
    }
    await ctx.db.patch(movement.walletIdTarget, {
      balance: targetWallet.balance + movement.value,
    });
  }

  return ctx.db.insert("movements", {
    userId,
    walletIdSource: movement.walletIdSource,
    walletIdTarget: movement.walletIdTarget,
    title: movement.title,
    value: movement.value,
    date: movement.date,
  });
}

async function updateMovementForUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  id: Id<"movements">,
  fields: MovementFields,
) {
  const movement = validateMovement(fields);

  const existing = await ctx.db.get(id);
  if (!existing || existing.userId !== userId) {
    throw new ConvexError(`Movement ${id} not found`);
  }

  // Reverse old movement
  if (existing.walletIdSource) {
    const oldSource = await ctx.db.get(existing.walletIdSource);
    if (oldSource) {
      await ctx.db.patch(existing.walletIdSource, {
        balance: oldSource.balance + existing.value,
      });
    }
  }

  if (existing.walletIdTarget) {
    const oldTarget = await ctx.db.get(existing.walletIdTarget);
    if (oldTarget) {
      await ctx.db.patch(existing.walletIdTarget, {
        balance: oldTarget.balance - existing.value,
      });
    }
  }

  if (movement.walletIdSource) {
    const sourceWallet = await ctx.db.get(movement.walletIdSource);
    if (!sourceWallet || sourceWallet.userId !== userId) {
      throw new ConvexError("Source wallet not found");
    }
    await ctx.db.patch(movement.walletIdSource, {
      balance: sourceWallet.balance - movement.value,
    });
  }

  if (movement.walletIdTarget) {
    const targetWallet = await ctx.db.get(movement.walletIdTarget);
    if (!targetWallet || targetWallet.userId !== userId) {
      throw new ConvexError("Target wallet not found");
    }
    await ctx.db.patch(movement.walletIdTarget, {
      balance: targetWallet.balance + movement.value,
    });
  }

  await ctx.db.patch(id, {
    walletIdSource: movement.walletIdSource,
    walletIdTarget: movement.walletIdTarget,
    title: movement.title,
    value: movement.value,
    date: movement.date,
  });

  return id;
}

export const getMovements = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);

    if (!userId)
      return { page: [], isDone: true, continueCursor: "", splitCursor: null };

    const results = await ctx.db
      .query("movements")
      .withIndex("by_userId_date", (q) => q.eq("userId", userId))
      .order("desc")
      .paginate(args.paginationOpts);

    const page = await Promise.all(
      results.page.map(async (movement) => {
        const [sourceWallet, targetWallet] = await Promise.all([
          movement.walletIdSource ? ctx.db.get(movement.walletIdSource) : null,
          movement.walletIdTarget ? ctx.db.get(movement.walletIdTarget) : null,
        ]);
        return {
          ...movement,
          sourceWalletName: sourceWallet?.name ?? "Unknown",
          targetWalletName: targetWallet?.name ?? "Unknown",
        };
      }),
    );

    return { ...results, page };
  },
});

export const getMovement = query({
  args: { id: v.id("movements") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const movement = await ctx.db.get(args.id);

    if (!movement || movement.userId !== userId) {
      throw new ConvexError(`Movement ${args.id} not found`);
    }

    return movement;
  },
});

export const getMovementsInternal = internalQuery({
  args: {
    userId: v.id("users"),
    dateFrom: v.optional(v.string()),
    dateToExclusive: v.optional(v.string()),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    const movements = await ctx.db
      .query("movements")
      .withIndex("by_userId_date", (q) => {
        const owner = q.eq("userId", args.userId);
        const from = args.dateFrom ? owner.gte("date", args.dateFrom) : owner;

        return args.dateToExclusive
          ? from.lt("date", args.dateToExclusive)
          : from;
      })
      .order("desc")
      .take(args.limit);

    return Promise.all(
      movements.map(async (movement) => {
        const [sourceWallet, targetWallet] = await Promise.all([
          movement.walletIdSource ? ctx.db.get(movement.walletIdSource) : null,
          movement.walletIdTarget ? ctx.db.get(movement.walletIdTarget) : null,
        ]);

        return {
          ...movement,
          sourceWalletName: sourceWallet?.name ?? null,
          targetWalletName: targetWallet?.name ?? null,
        };
      }),
    );
  },
});

export const getMovementInternal = internalQuery({
  args: { userId: v.id("users"), id: v.id("movements") },
  handler: async (ctx, args) => {
    const movement = await ctx.db.get(args.id);

    if (!movement || movement.userId !== args.userId) return null;

    return movement;
  },
});

export const createMovement = mutation({
  args: movementArgs,
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    return createMovementForUser(ctx, userId, args);
  },
});

export const createMovementInternal = internalMutation({
  args: { userId: v.id("users"), ...movementArgs },
  handler: async (ctx, args) => {
    const { userId, ...movement } = args;

    return createMovementForUser(ctx, userId, movement);
  },
});

export const updateMovement = mutation({
  args: { id: v.id("movements"), ...movementArgs },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { id, ...fields } = args;

    return updateMovementForUser(ctx, userId, id, fields);
  },
});

export const updateMovementInternal = internalMutation({
  args: { userId: v.id("users"), id: v.id("movements"), ...movementArgs },
  handler: async (ctx, args) => {
    const { userId, id, ...fields } = args;

    return updateMovementForUser(ctx, userId, id, fields);
  },
});

export const deleteMovement = mutation({
  args: { id: v.id("movements") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const movement = await ctx.db.get(args.id);
    if (!movement || movement.userId !== userId) {
      throw new ConvexError(`Movement ${args.id} not found`);
    }

    if (movement.walletIdSource) {
      const sourceWallet = await ctx.db.get(movement.walletIdSource);
      if (sourceWallet) {
        await ctx.db.patch(movement.walletIdSource, {
          balance: sourceWallet.balance + movement.value,
        });
      }
    }

    if (movement.walletIdTarget) {
      const targetWallet = await ctx.db.get(movement.walletIdTarget);
      if (targetWallet) {
        await ctx.db.patch(movement.walletIdTarget, {
          balance: targetWallet.balance - movement.value,
        });
      }
    }

    await ctx.db.delete(args.id);

    return movement;
  },
});
