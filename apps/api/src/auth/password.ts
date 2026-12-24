import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 50

const SCRYPT_N = 32768
const SCRYPT_R = 8
const SCRYPT_P = 3
const SCRYPT_KEYLEN = 32
const SCRYPT_SALT_BYTES = 16
const SCRYPT_MAXMEM = 128 * 1024 * 1024

const COMMON_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  '11111111',
  '00000000',
  '88888888',
  '66666666',
  '87654321',
  '12341234',
  '11223344',
  '12121212',
  '123123123',
  'abcd1234',
  'abc12345',
  'abc123456',
  'a1234567',
  'a12345678',
  'a123456789',
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'passw0rd',
  'p@ssw0rd',
  'qwerty12',
  'qwerty123',
  'qwerty1234',
  'qwertyui',
  'qwertyuiop',
  'asdfghjk',
  'asdf1234',
  'zxcvbnm1',
  '1qaz2wsx',
  '1q2w3e4r',
  '1q2w3e4r5t',
  'iloveyou',
  'iloveyou1',
  'welcome1',
  'admin123',
  'admin1234',
  'admin888',
  'root1234',
  'letmein1',
  'woaini1314',
  'woaini520',
  '5201314520',
  '1314520520',
  'qq123456',
  'abc123',
  'test1234',
  'changeme',
  'sunshine1',
  'monkey123',
  'dragon123',
  'football1',
  'baseball1',
])

function deriveKey(
  password: string,
  salt: Buffer,
  keylen: number,
  params: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      keylen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: SCRYPT_MAXMEM,
      },
      (err, derivedKey) => {
        if (err) reject(err)
        else resolve(derivedKey)
      },
    )
  })
}

function sameParams(
  a: { N: number; r: number; p: number },
  b: { N: number; r: number; p: number },
) {
  return a.N === b.N && a.r === b.r && a.p === b.p
}

/**
 * Returns a user-facing policy error, or null when the password is acceptable.
 * Passwords are never trimmed or normalized; 8–50 code units exactly as typed.
 */
export function passwordPolicyError(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    return '密码长度在 8 到 50 位之间'
  }
  if (password.trim().length === 0) return '密码长度在 8 到 50 位之间'
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return '密码过于常见，请更换密码'
  }
  return null
}

/** scrypt$N$r$p$salt$hash, base64url encoded salt/hash. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES)
  const params = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }
  const key = await deriveKey(password, salt, SCRYPT_KEYLEN, params)
  return [
    'scrypt',
    String(params.N),
    String(params.r),
    String(params.p),
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$')
}

interface ParsedPasswordHash {
  params: { N: number; r: number; p: number }
  salt: Buffer
  key: Buffer
}

function parsePasswordHash(stored: string): ParsedPasswordHash | null {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null
  const N = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 16384 ||
    N > 131072 ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 16
  ) {
    return null
  }
  const salt = Buffer.from(parts[4] ?? '', 'base64url')
  const key = Buffer.from(parts[5] ?? '', 'base64url')
  if (salt.length < 16 || key.length !== SCRYPT_KEYLEN) return null
  return { params: { N, r, p }, salt, key }
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored)
  if (!parsed) return false
  let derived: Buffer
  try {
    derived = await deriveKey(password, parsed.salt, parsed.key.length, parsed.params)
  } catch {
    return false
  }
  return derived.length === parsed.key.length && timingSafeEqual(derived, parsed.key)
}

export function passwordNeedsRehash(stored: string): boolean {
  const parsed = parsePasswordHash(stored)
  if (!parsed) return true
  return !sameParams(parsed.params, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
}
