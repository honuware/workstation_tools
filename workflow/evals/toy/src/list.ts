// A list of numbers kept in ascending order, with no repeats.

export class SortedList {
  private values: number[] = [];

  constructor(values: number[] = []) {
    for (const v of values) this.add(v);
  }

  /** Adds a value in its place; a value already there is not added twice. */
  add(value: number): void {
    if (this.find(value) >= 0) return;
    let at = 0;
    while (at < this.values.length && this.values[at] < value) at++;
    this.values.splice(at, 0, value);
  }

  /** Removes a value, if it is there. */
  remove(value: number): void {
    const at = this.find(value);
    if (at >= 0) this.values.splice(at, 1);
  }

  /** The value's index, or -1 when it isn't in the list. */
  find(value: number): number {
    let low = 0;
    let high = this.values.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (this.values[middle] === value) return middle;
      if (this.values[middle] < value) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }

  get size(): number {
    return this.values.length;
  }

  toArray(): number[] {
    return [...this.values];
  }
}
