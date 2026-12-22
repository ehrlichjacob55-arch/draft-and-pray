import type { Slot } from "../roster";

/**
 * A slot's occupant from a round on (docs/design/10: `ROSTER#<team>#<slot>#<fromRound>`). The
 * draft creates one entry per slot with fromRound 1; a commissioner roster exception adds another
 * for the same slot with a later fromRound, so one slot can hold different players in different
 * rounds.
 */
export interface RosterAssignment {
  slot: Slot;
  playerId: string;
  /** 1 = Wild Card ... 4 = Super Bowl. */
  fromRound: number;
}

/** Each slot's holder in `round`: per slot, the latest entry with `fromRound <= round`. */
export function rosterSlotsForRound<T extends RosterAssignment>(
  assignments: readonly T[],
  round: number,
): Map<Slot, T> {
  const bySlot = new Map<Slot, T>();
  for (const a of assignments) {
    if (a.fromRound > round) continue;
    const cur = bySlot.get(a.slot);
    if (!cur || a.fromRound > cur.fromRound) bySlot.set(a.slot, a);
  }
  return bySlot;
}

/** Player ids occupying the team's slots in `round`. */
export function rosterPlayersForRound(
  assignments: readonly RosterAssignment[],
  round: number,
): string[] {
  return [...rosterSlotsForRound(assignments, round).values()].map((a) => a.playerId);
}
