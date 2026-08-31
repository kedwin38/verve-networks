/** Devices — customer/device associations with policy-driven limits (spec §9). */
import { ConflictError, NotFoundError, ValidationError } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';

const MAC_RE = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;

export function normalizeMac(mac: string): string {
  return mac.trim().toUpperCase().replace(/-/g, ':');
}

export async function upsertDevice(input: {
  customerId: string; macAddress: string; ipAddress?: string; hostname?: string; maxDevices?: number;
}) {
  if (!MAC_RE.test(input.macAddress)) throw new ValidationError('Invalid MAC address format');
  const mac = normalizeMac(input.macAddress);
  const customer = await prisma.customer.findUnique({
    where: { id: input.customerId },
    include: { devices: true, subscriptions: { where: { status: { in: ['ACTIVE', 'FUP'] } }, take: 1, include: { package: true } } },
  });
  if (!customer) throw new NotFoundError('Customer', input.customerId);

  const existing = customer.devices.find((d) => d.mac === mac);
  if (existing) {
    return prisma.device.update({
      where: { id: existing.id },
      data: { ip: input.ipAddress ?? existing.ip, hostname: input.hostname ?? existing.hostname, lastSeen: new Date() },
    });
  }
  const maxDevices = input.maxDevices ?? customer.subscriptions[0]?.package.maxDevices ?? 1;
  if (customer.devices.filter((d) => d.status === 'ACTIVE').length >= maxDevices) {
    throw new ConflictError(`Device limit reached (${maxDevices}). Upgrade package or remove a device.`);
  }
  return prisma.device.create({
    data: {
      customerId: input.customerId,
      mac,
      ip: input.ipAddress,
      hostname: input.hostname,
      vendor: ouiVendor(mac),
      lastSeen: new Date(),
    },
  });
}

export async function listDevices(customerId: string) {
  return prisma.device.findMany({ where: { customerId }, orderBy: { lastSeen: 'desc' } });
}

export async function setDeviceStatus(deviceId: string, status: 'ACTIVE' | 'BLOCKED' | 'RETIRED') {
  const d = await prisma.device.findUnique({ where: { id: deviceId } });
  if (!d) throw new NotFoundError('Device', deviceId);
  return prisma.device.update({ where: { id: deviceId }, data: { status } });
}

function ouiVendor(mac: string): string | undefined {
  const prefix = mac.slice(0, 8);
  const table: Record<string, string> = {
    '00:11:22': 'ExampleVendor', 'DC:2C:6E': 'RouterBoard', '48:8F:5A': 'Tenda',
    'C8:3A:35': 'Huawei', 'E4:8D:8C': 'RouterOS',
  };
  return table[prefix];
}
