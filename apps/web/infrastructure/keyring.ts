/** Singleton keyring for envelope encryption from env-provided master keys. */
import { Keyring } from '@isp-os/crypto';
import { env } from './config';

let _kr: Keyring | null = null;
export function keyring(): Keyring {
  if (!_kr) _kr = Keyring.fromEnv(env.MASTER_KEYS);
  return _kr;
}
