/** Raised when no approval exists for the requested id. */
export class ApprovalNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`Approval "${id}" not found`);
    this.name = "ApprovalNotFoundError";
  }
}

/** Raised when deciding an approval that was already decided. */
export class ApprovalAlreadyDecidedError extends Error {
  constructor(public readonly id: string) {
    super(`Approval "${id}" has already been decided`);
    this.name = "ApprovalAlreadyDecidedError";
  }
}

/** Raised when an approval id is unsafe to use as a file name. */
export class InvalidApprovalIdError extends Error {
  constructor(public readonly id: string) {
    super(`Invalid approval id: "${id}"`);
    this.name = "InvalidApprovalIdError";
  }
}

/** Raised when "request changes" targets an approval that is not a stage checkpoint. */
export class ApprovalNotRevisableError extends Error {
  constructor(public readonly id: string) {
    super(`Approval "${id}" cannot be sent back for changes`);
    this.name = "ApprovalNotRevisableError";
  }
}

/** Raised when answering an approval that is not an agent's `operator.question`. */
export class ApprovalNotAnswerableError extends Error {
  constructor(public readonly id: string) {
    super(`Approval "${id}" is not a question to answer`);
    this.name = "ApprovalNotAnswerableError";
  }
}

/**
 * Raised on a secondary instance (shared/instance-role) when deciding an approval
 * whose run it doesn't own: the gated child lives in the primary process, so a
 * decision here could never resume it. Decide it in the primary (ZibbyOS.app).
 */
export class ApprovalOwnedElsewhereError extends Error {
  constructor(public readonly id: string) {
    super(
      `Approval "${id}" belongs to a run owned by the primary ZibbyOS instance — decide it there`,
    );
    this.name = "ApprovalOwnedElsewhereError";
  }
}

/** Raised when the operator's choices cannot be approved as given; the approval stays pending. */
export class ApprovalChoiceInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalChoiceInvalidError";
  }
}
