// Public surface of the gates feature — its data layer. Other features import
// from here, not from gates/queries/* internals. Never re-export
// Screen (it would drag the whole view graph into every consumer and risk cycles).
export * from "./queries";
