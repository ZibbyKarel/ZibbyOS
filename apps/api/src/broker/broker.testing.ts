import type { BrokerAction, BrokerService } from "./broker.service";

/** A broker for unit tests: runs `act`, records the actions it was given; no pause, no files. */
export function passthroughBroker(): BrokerService & { actions: BrokerAction[] } {
  const actions: BrokerAction[] = [];
  return {
    actions,
    perform: async <T>(action: BrokerAction, act: () => Promise<T>) => {
      actions.push(action);
      return act();
    },
  } as unknown as BrokerService & { actions: BrokerAction[] };
}
