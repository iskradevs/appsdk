export interface IskraAPIErrorMetadata {
  readonly title?: string | undefined;
  readonly detail?: string | undefined;
  readonly requestId?: string | undefined;
  readonly retryAfter?: string | undefined;
  readonly path?: string | undefined;
}

export class IskraAPIError extends Error implements IskraAPIErrorMetadata {
  readonly status: number;
  readonly code: string;

  readonly title?: string | undefined;
  readonly detail?: string | undefined;
  readonly requestId?: string | undefined;
  readonly retryAfter?: string | undefined;
  readonly path?: string | undefined;

  constructor(status: number, code: string, message: string, metadata: IskraAPIErrorMetadata = {}) {
    super(message);
    this.name = "IskraAPIError";
    this.status = status;
    this.code = code;
    this.title = metadata.title;
    this.detail = metadata.detail;
    this.requestId = metadata.requestId;
    this.retryAfter = metadata.retryAfter;
    this.path = metadata.path;
  }
}
