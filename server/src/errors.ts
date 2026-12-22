export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Lets the app tell refusals apart without reading the message. */
    public code?: string,
  ) {
    super(message);
  }
}
