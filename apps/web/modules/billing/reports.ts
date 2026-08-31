/** Revenue & analytics reports (spec §105–106). */
import { prisma } from '@/infrastructure/db';

export async function revenueSummary(days = 30) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [total, refunded, byDay, byPackage, successRate] = await Promise.all([
    prisma.payment.aggregate({ where: { status: 'SUCCESS', completedAt: { gte: since } }, _sum: { amountKes: true }, _count: true }),
    prisma.payment.aggregate({ where: { status: 'REFUNDED', updatedAt: { gte: since } }, _sum: { amountKes: true }, _count: true }),
    prisma.$queryRaw<Array<{ day: Date; revenue: bigint; count: bigint }>>`
      SELECT date_trunc('day', "completedAt") AS day, SUM("amountKes") AS revenue, COUNT(*) AS count
      FROM "Payment" WHERE status='SUCCESS' AND "completedAt" >= ${since}
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<Array<{ name: string; revenue: bigint; count: bigint }>>`
      SELECT p.name, SUM(pay."amountKes") AS revenue, COUNT(*) AS count
      FROM "Payment" pay JOIN "Package" p ON p.id = pay."packageId"
      WHERE pay.status='SUCCESS' AND pay."completedAt" >= ${since}
      GROUP BY p.name ORDER BY revenue DESC`,
    prisma.payment.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: true }),
  ]);
  const attempts = successRate.reduce((a, g) => a + g._count, 0);
  const success = successRate.find((g) => g.status === 'SUCCESS')?._count ?? 0;
  return {
    grossRevenueKes: Number(total._sum.amountKes ?? 0),
    paymentCount: total._count,
    refundedKes: Number(refunded._sum.amountKes ?? 0),
    successRatePct: attempts ? Math.round((success / attempts) * 1000) / 10 : null,
    byDay: byDay.map((d) => ({ day: d.day, revenueKes: Number(d.revenue), payments: Number(d.count) })),
    byPackage: byPackage.map((p) => ({ package: p.name, revenueKes: Number(p.revenue), purchases: Number(p.count) })),
  };
}

export async function usageAnalytics(days = 30) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [byRouter, peak] = await Promise.all([
    prisma.$queryRaw<Array<{ key: string; sessions: bigint }>>`
      SELECT r.key, COUNT(s.id) AS sessions FROM "Session" s
      JOIN "Router" r ON r.id = s."routerId"
      WHERE s."startTime" >= ${since} GROUP BY r.key ORDER BY sessions DESC`,
    prisma.$queryRaw<Array<{ hour: Date; online: bigint }>>`
      SELECT date_trunc('hour', "startTime") AS hour, COUNT(*) AS online
      FROM "Session" WHERE "startTime" >= ${since}
      GROUP BY 1 ORDER BY online DESC LIMIT 5`,
  ]);
  const fupRate = await prisma.$queryRaw<Array<{ rate: number | null }>>`
    SELECT ROUND(COUNT(*) FILTER (WHERE status='FUP')::numeric / NULLIF(COUNT(*), 0), 3) AS rate
    FROM "Subscription" WHERE status IN ('ACTIVE','FUP')`;
  return {
    sessionsByRouter: byRouter.map((r) => ({ router: r.key, sessions: Number(r.sessions) })),
    peakHours: peak.map((p) => ({ hour: p.hour, sessions: Number(p.online) })),
    fupRatePct: fupRate[0]?.rate != null ? Number(fupRate[0].rate) * 100 : 0,
  };
}

export async function dashboardLiveTable(limit = 50) {
  // Customer live table (spec §54): join open sessions with subscription/FUP
  return prisma.session.findMany({
    where: { status: { in: ['ONLINE', 'THROTTLED', 'DISCONNECTING'] } },
    orderBy: { lastSeenAt: 'desc' }, take: limit,
    include: {
      customer: { select: { customerNumber: true, phone: true, status: true } },
      router: { select: { key: true, name: true } },
      subscription: {
        select: {
          id: true, status: true, expiryTime: true,
          package: { select: { name: true } },
          fupState: { select: { status: true, usedBytes: true, limitBytes: true } },
        },
      },
    },
  });
}
