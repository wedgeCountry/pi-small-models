export class GraphVersion {
  private version = 0;

  bump(): number {
    this.version += 1;
    return this.version;
  }

  get current(): number {
    return this.version;
  }

  stamp(): string {
    return `ver:${this.version}`;
  }
}
