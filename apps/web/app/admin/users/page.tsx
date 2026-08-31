import { Card, Badge, statusTone, Table, Empty, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { prisma } from '@/infrastructure/db';
import { CreateUserForm } from './create-user-form';

export const dynamic = 'force-dynamic';

export default async function AdminUsers() {
  const admin = await requirePermission('users.read');
  const [users, roles] = await Promise.all([
    prisma.adminUser.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true, displayName: true, isActive: true, lastLoginAt: true, roles: { include: { role: true } } },
    }),
    prisma.role.findMany({ include: { _count: { select: { permissions: true } } } }),
  ]);
  const canWrite = admin.roles.includes('SUPER_ADMIN');

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <Card title={`Admin users (${users.length})`}>
          {users.length === 0 ? <Empty /> : (
            <Table head={['Email', 'Name', 'Roles', 'Status', 'Last login']}>
              {users.map((u) => (
                <tr key={u.id} className="tr-hover">
                  <td className="td">{u.email}</td>
                  <td className="td">{u.displayName}</td>
                  <td className="td">
                    <div className="flex flex-wrap gap-1">
                      {u.roles.map((r) => <Badge key={r.role.id} tone="info">{r.role.name}</Badge>)}
                    </div>
                  </td>
                  <td className="td"><Badge tone={statusTone(u.isActive ? 'ACTIVE' : 'BLOCKED')}>{u.isActive ? 'ACTIVE' : 'DISABLED'}</Badge></td>
                  <td className="td text-xs">{fmtDate(u.lastLoginAt)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title="Roles & permissions (RBAC)">
          <div className="space-y-2">
            {roles.map((r) => (
              <div key={r.id} className="text-sm">
                <span className="font-medium text-slate-200">{r.name}</span>
                <span className="ml-2 text-xs text-slate-500">({r._count.permissions} permissions)</span>
              </div>
            ))}
          </div>
        </Card>
      </div>
      {canWrite && (
        <Card title="Create admin user">
          <CreateUserForm roles={roles.map((r) => r.name)} />
        </Card>
      )}
    </div>
  );
}
