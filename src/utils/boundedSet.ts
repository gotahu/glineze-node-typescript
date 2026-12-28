/**
 * 件数に上限のある集合。上限を超えたら、最も古いものから忘れる。
 * 「一度だけ知らせる」ための記録が、長期の稼働で増え続けないようにするために使う。
 */
export class BoundedSet<T> {
  private readonly values = new Set<T>();

  constructor(private readonly maxSize: number) {}

  public get size(): number {
    return this.values.size;
  }

  /** まだ含まれていなければ加えて true を返す。 */
  public add(value: T): boolean {
    if (this.values.has(value)) return false;
    this.values.add(value);
    if (this.values.size > this.maxSize) {
      const [oldest] = this.values;
      this.values.delete(oldest);
    }
    return true;
  }

  public delete(value: T): void {
    this.values.delete(value);
  }
}
