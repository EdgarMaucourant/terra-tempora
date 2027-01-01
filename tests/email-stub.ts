/** Stands in for Cloudflare's own class, keeping what it was given. */
export class EmailMessage {
  constructor(
    readonly from: string,
    readonly to: string,
    readonly raw: string,
  ) {}
}
