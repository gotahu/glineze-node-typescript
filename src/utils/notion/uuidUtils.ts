/** UUID のハイフンと大文字小文字の違いをなくす。 */
export function normalizeUUID(uuid: string): string {
  return uuid.trim().replaceAll('-', '').toLowerCase();
}

/**
 * 2つのUUIDが同一かどうかを判定する関数
 * @param uuid1 判定対象のUUID (ハイフンあり/なし)
 * @param uuid2 判定対象のUUID (ハイフンあり/なし)
 * @returns 同一なら true、異なるなら false
 */
export function areUUIDsEqual(uuid1: string, uuid2: string): boolean {
  return normalizeUUID(uuid1) === normalizeUUID(uuid2);
}
