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

export const getExpenseGroups = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);

    if (!userId)
      return { page: [], isDone: true, continueCursor: "", splitCursor: null };

    const results = await ctx.db
      .query("expenseGroups")
      .withIndex("by_userId_date", (q) => q.eq("userId", userId))
      .order("desc")
      .paginate(args.paginationOpts);

    const page = await Promise.all(
      results.page.map(async (group) => {
        const wallet = await ctx.db.get(group.walletId);

        const items = await ctx.db
          .query("expenses")
          .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
          .collect();

        const totalValue = items.reduce((sum, item) => sum + item.value, 0);

        return {
          ...group,
          walletName: wallet?.name ?? "No wallet",
          itemCount: items.length,
          totalValue,
        };
      }),
    );

    return { ...results, page };
  },
});

export const getAllExpenseGroups = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);

    if (!userId) return [];

    const groups = await ctx.db
      .query("expenseGroups")
      .withIndex("by_userId_date", (q) => q.eq("userId", userId))
      .order("desc")
      .collect();

    return Promise.all(
      groups.map(async (group) => {
        const wallet = await ctx.db.get(group.walletId);

        const items = await ctx.db
          .query("expenses")
          .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
          .collect();

        const totalValue = items.reduce((sum, item) => sum + item.value, 0);

        const categoryNames = [
          ...new Set(
            await Promise.all(
              items.map(async (item) => {
                const cat = await ctx.db.get(item.categoryId);
                return cat?.name ?? "No category";
              }),
            ),
          ),
        ];

        const bucketNames = [
          ...new Set(
            await Promise.all(
              items.map(async (item) => {
                const bucket = await ctx.db.get(item.bucketId);
                return bucket?.name ?? "No bucket";
              }),
            ),
          ),
        ];

        return {
          _id: group._id,
          _creationTime: group._creationTime,
          type: "expense_group" as const,
          title: `${items.length} items`,
          value: totalValue,
          source: group.source,
          categoryName: categoryNames.join(", "),
          bucketName: bucketNames.join(", "),
          walletName: wallet?.name ?? "No wallet",
          date: group.date,
        };
      }),
    );
  },
});

export const getExpenseGroupsInternal = internalQuery({
  args: {
    userId: v.id("users"),
    dateFrom: v.optional(v.string()),
    dateToExclusive: v.optional(v.string()),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    const groups = await ctx.db
      .query("expenseGroups")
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
      groups.map(async (group) => {
        const [wallet, items] = await Promise.all([
          ctx.db.get(group.walletId),
          ctx.db
            .query("expenses")
            .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
            .collect(),
        ]);

        const [categories, buckets] = await Promise.all([
          Promise.all(
            items.map(
              async (item) =>
                (await ctx.db.get(item.categoryId))?.name ?? "No category",
            ),
          ),
          Promise.all(
            items.map(
              async (item) =>
                (await ctx.db.get(item.bucketId))?.name ?? "No bucket",
            ),
          ),
        ]);

        return {
          id: group._id,
          date: group.date,
          source: group.source,
          description: group.description ?? "",
          wallet: wallet?.name ?? "No wallet",
          itemCount: items.length,
          total: items.reduce((sum, item) => sum + item.value, 0),
          categories: [...new Set(categories)],
          buckets: [...new Set(buckets)],
        };
      }),
    );
  },
});

export const getExpenseGroup = query({
  args: { id: v.id("expenseGroups") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const group = await ctx.db.get(args.id);

    if (!group || group.userId !== userId) {
      throw new ConvexError(`Expense group ${args.id} not found`);
    }

    return group;
  },
});

export const getExpenseGroupItems = query({
  args: { groupId: v.id("expenseGroups") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const group = await ctx.db.get(args.groupId);
    if (!group || group.userId !== userId) {
      throw new ConvexError(`Expense group ${args.groupId} not found`);
    }

    const items = await ctx.db
      .query("expenses")
      .withIndex("by_groupId", (q) => q.eq("groupId", args.groupId))
      .collect();

    const enriched = await Promise.all(
      items.map(async (item) => {
        const [bucket, category] = await Promise.all([
          ctx.db.get(item.bucketId),
          ctx.db.get(item.categoryId),
        ]);

        return {
          ...item,
          bucketName: bucket?.name ?? "No bucket",
          categoryName: category?.name ?? "No category",
        };
      }),
    );

    return enriched;
  },
});

type ExpenseGroupItem = {
  bucketId: Id<"buckets">;
  categoryId: Id<"categories">;
  title: string;
  value: number;
  description?: string;
};

type ExpenseGroupFields = {
  walletId: Id<"wallets">;
  date: string;
  source: string;
  description?: string;
  items: ExpenseGroupItem[];
};

const expenseGroupItemValidator = v.object({
  bucketId: v.id("buckets"),
  categoryId: v.id("categories"),
  title: v.string(),
  value: v.number(),
  description: v.optional(v.string()),
});

const expenseGroupArgs = {
  walletId: v.id("wallets"),
  date: v.string(),
  source: v.string(),
  description: v.optional(v.string()),
  items: v.array(expenseGroupItemValidator),
};

function validateExpenseGroup(fields: ExpenseGroupFields): ExpenseGroupFields {
  const source = fields.source.trim();
  if (source.length > 100)
    throw new ConvexError("Source must be 100 characters or less");

  if (fields.items.length < 1)
    throw new ConvexError("At least one item is required");

  const description = fields.description?.trim();
  if (description && description.length > 255)
    throw new ConvexError("Description must be 255 characters or less");

  const items = fields.items.map((item) => {
    const title = item.title.trim();
    if (title.length < 1) throw new ConvexError("Item title is required");
    if (title.length > 100)
      throw new ConvexError("Item title must be 100 characters or less");

    return {
      ...item,
      title,
      description: item.description?.trim() || undefined,
    };
  });

  return {
    ...fields,
    source,
    description: description || undefined,
    items,
  };
}

async function validateExpenseGroupTargets(
  ctx: MutationCtx,
  userId: Id<"users">,
  fields: ExpenseGroupFields,
) {
  const wallet = await ctx.db.get(fields.walletId);
  if (!wallet || wallet.userId !== userId) {
    throw new ConvexError("Please select a valid wallet");
  }

  for (const item of fields.items) {
    const bucket = await ctx.db.get(item.bucketId);
    if (!bucket || bucket.userId !== userId) {
      throw new ConvexError("Please select a valid bucket");
    }

    const category = await ctx.db.get(item.categoryId);
    if (!category || category.userId !== userId) {
      throw new ConvexError("Please select a valid category");
    }
  }

  return wallet;
}

async function createExpenseGroupForUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  fields: ExpenseGroupFields,
) {
  const group = validateExpenseGroup(fields);
  const wallet = await validateExpenseGroupTargets(ctx, userId, group);

  const groupId = await ctx.db.insert("expenseGroups", {
    userId,
    walletId: group.walletId,
    date: group.date,
    source: group.source,
    description: group.description,
  });

  const totalValue = group.items.reduce((sum, item) => sum + item.value, 0);

  for (const item of group.items) {
    await ctx.db.insert("expenses", {
      userId,
      walletId: group.walletId,
      bucketId: item.bucketId,
      categoryId: item.categoryId,
      groupId,
      title: item.title,
      description: item.description || "",
      value: item.value,
      source: group.source,
      date: group.date,
    });

    const bucket = await ctx.db.get(item.bucketId);
    if (bucket) {
      await ctx.db.patch(item.bucketId, {
        balance: bucket.balance - item.value,
      });
    }
  }

  await ctx.db.patch(group.walletId, {
    balance: wallet.balance - totalValue,
  });

  return groupId;
}

async function updateExpenseGroupForUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  id: Id<"expenseGroups">,
  fields: ExpenseGroupFields,
) {
  const existing = await ctx.db.get(id);
  if (!existing || existing.userId !== userId) {
    throw new ConvexError(`Expense group ${id} not found`);
  }

  const group = validateExpenseGroup(fields);
  const wallet = await validateExpenseGroupTargets(ctx, userId, group);

  const oldItems = await ctx.db
    .query("expenses")
    .withIndex("by_groupId", (q) => q.eq("groupId", id))
    .collect();

  const oldTotal = oldItems.reduce((sum, item) => sum + item.value, 0);
  const newTotal = group.items.reduce((sum, item) => sum + item.value, 0);

  if (existing.walletId === group.walletId) {
    await ctx.db.patch(group.walletId, {
      balance: wallet.balance + oldTotal - newTotal,
    });
  } else {
    const oldWallet = await ctx.db.get(existing.walletId);
    if (oldWallet) {
      await ctx.db.patch(existing.walletId, {
        balance: oldWallet.balance + oldTotal,
      });
    }

    await ctx.db.patch(group.walletId, {
      balance: wallet.balance - newTotal,
    });
  }

  for (const item of oldItems) {
    const bucket = await ctx.db.get(item.bucketId);
    if (bucket) {
      await ctx.db.patch(item.bucketId, {
        balance: bucket.balance + item.value,
      });
    }
  }

  for (const item of oldItems) {
    await ctx.db.delete(item._id);
  }

  await ctx.db.patch(id, {
    walletId: group.walletId,
    date: group.date,
    source: group.source,
    description: group.description,
  });

  for (const item of group.items) {
    await ctx.db.insert("expenses", {
      userId,
      walletId: group.walletId,
      bucketId: item.bucketId,
      categoryId: item.categoryId,
      groupId: id,
      title: item.title,
      description: item.description || "",
      value: item.value,
      source: group.source,
      date: group.date,
    });

    const bucket = await ctx.db.get(item.bucketId);
    if (bucket) {
      await ctx.db.patch(item.bucketId, {
        balance: bucket.balance - item.value,
      });
    }
  }

  return id;
}

export const createExpenseGroup = mutation({
  args: expenseGroupArgs,
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    return createExpenseGroupForUser(ctx, userId, args);
  },
});

export const createExpenseGroupInternal = internalMutation({
  args: { userId: v.id("users"), ...expenseGroupArgs },
  handler: async (ctx, args) => {
    const { userId, ...group } = args;

    return createExpenseGroupForUser(ctx, userId, group);
  },
});

export const updateExpenseGroup = mutation({
  args: { id: v.id("expenseGroups"), ...expenseGroupArgs },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const { id, ...fields } = args;

    return updateExpenseGroupForUser(ctx, userId, id, fields);
  },
});

export const updateExpenseGroupInternal = internalMutation({
  args: {
    userId: v.id("users"),
    id: v.id("expenseGroups"),
    ...expenseGroupArgs,
  },
  handler: async (ctx, args) => {
    const { userId, id, ...fields } = args;

    return updateExpenseGroupForUser(ctx, userId, id, fields);
  },
});

export const deleteExpenseGroup = mutation({
  args: { id: v.id("expenseGroups") },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);

    const group = await ctx.db.get(args.id);
    if (!group || group.userId !== userId) {
      throw new ConvexError(`Expense group ${args.id} not found`);
    }

    const items = await ctx.db
      .query("expenses")
      .withIndex("by_groupId", (q) => q.eq("groupId", args.id))
      .collect();

    const totalValue = items.reduce((sum, item) => sum + item.value, 0);

    const wallet = await ctx.db.get(group.walletId);
    if (wallet) {
      await ctx.db.patch(group.walletId, {
        balance: wallet.balance + totalValue,
      });
    }

    for (const item of items) {
      const bucket = await ctx.db.get(item.bucketId);
      if (bucket) {
        await ctx.db.patch(item.bucketId, {
          balance: bucket.balance + item.value,
        });
      }
      await ctx.db.delete(item._id);
    }

    await ctx.db.delete(args.id);

    return group;
  },
});
