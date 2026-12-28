import React, { useEffect, useMemo, useRef, useState } from 'react';

export type RideCardAnimationState = 'entering' | 'entered' | 'exiting';

interface AnimatedEntry<T> {
  key: string;
  item: T;
  phase: RideCardAnimationState;
  initial: boolean;
}

interface AnimatedRideCardListProps<T> {
  items: T[];
  getKey: (item: T) => string;
  renderItem: (item: T, state: RideCardAnimationState) => React.ReactNode;
  className?: string;
  itemSpacing?: 'none' | 'sm' | 'md';
  divided?: boolean;
  emptyState?: React.ReactNode;
  exitDurationMs?: number;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Renders a list of ride cards with smooth CSS enter and exit transitions.
 * Newly arriving items smoothly expand and slide/fade in; removed items remain
 * mounted briefly while collapsing and fading out cleanly with zero layout jump.
 */
export function AnimatedRideCardList<T>({
  items,
  getKey,
  renderItem,
  className = '',
  itemSpacing = 'none',
  divided = false,
  emptyState,
  exitDurationMs = 250,
}: AnimatedRideCardListProps<T>) {
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;

  const [entries, setEntries] = useState<AnimatedEntry<T>[]>(() =>
    items.map((item) => ({
      key: getKey(item),
      item,
      phase: 'entered',
      initial: true,
    }))
  );

  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const enterFramesRef = useRef<Map<string, { raf1: number; raf2?: number }>>(new Map());
  const isFirstEffectRef = useRef(true);

  // Pure reconciliation of incoming items into animated entries (no side effects inside updater).
  useEffect(() => {
    const keyOf = getKeyRef.current;
    const reduced = prefersReducedMotion();

    if (isFirstEffectRef.current) {
      isFirstEffectRef.current = false;
      setEntries(
        items.map((item) => ({
          key: keyOf(item),
          item,
          phase: 'entered',
          initial: true,
        }))
      );
      return;
    }

    const nextByKey = new Map<string, T>();
    const nextOrder: string[] = [];
    for (const item of items) {
      const key = keyOf(item);
      if (!nextByKey.has(key)) {
        nextByKey.set(key, item);
        nextOrder.push(key);
      }
    }

    setEntries((prev) => {
      const prevByKey = new Map<string, AnimatedEntry<T>>();
      for (const entry of prev) {
        prevByKey.set(entry.key, entry);
      }

      const result: AnimatedEntry<T>[] = [];
      const placed = new Set<string>();
      let nextIdx = 0;

      for (const prevEntry of prev) {
        if (!nextByKey.has(prevEntry.key)) {
          if (reduced) {
            continue;
          }
          result.push({
            ...prevEntry,
            phase: 'exiting',
            initial: false,
          });
          placed.add(prevEntry.key);
          continue;
        }

        while (nextIdx < nextOrder.length && nextOrder[nextIdx] !== prevEntry.key) {
          const candidateKey = nextOrder[nextIdx];
          nextIdx += 1;
          if (placed.has(candidateKey)) continue;
          const existing = prevByKey.get(candidateKey);
          const candidateItem = nextByKey.get(candidateKey)!;
          if (existing) {
            result.push({
              key: candidateKey,
              item: candidateItem,
              phase: existing.phase === 'exiting' ? 'entered' : existing.phase,
              initial: existing.initial,
            });
          } else {
            result.push({
              key: candidateKey,
              item: candidateItem,
              phase: reduced ? 'entered' : 'entering',
              initial: false,
            });
          }
          placed.add(candidateKey);
        }

        if (!placed.has(prevEntry.key)) {
          const updatedItem = nextByKey.get(prevEntry.key)!;
          result.push({
            key: prevEntry.key,
            item: updatedItem,
            phase: prevEntry.phase === 'exiting' ? 'entered' : prevEntry.phase,
            initial: prevEntry.initial,
          });
          placed.add(prevEntry.key);
          if (nextOrder[nextIdx] === prevEntry.key) {
            nextIdx += 1;
          }
        }
      }

      for (const key of nextOrder) {
        if (placed.has(key)) continue;
        const item = nextByKey.get(key)!;
        const existing = prevByKey.get(key);
        if (existing) {
          result.push({
            key,
            item,
            phase: existing.phase === 'exiting' ? 'entered' : existing.phase,
            initial: existing.initial,
          });
        } else {
          result.push({
            key,
            item,
            phase: reduced ? 'entered' : 'entering',
            initial: false,
          });
        }
        placed.add(key);
      }

      if (
        prev.length === result.length &&
        prev.every(
          (entry, idx) =>
            entry.key === result[idx].key &&
            entry.item === result[idx].item &&
            entry.phase === result[idx].phase &&
            entry.initial === result[idx].initial
        )
      ) {
        return prev;
      }

      return result;
    });
  }, [items]);

  // Schedule enter frame promotions and exit cleanup timers cleanly based on rendered entries.
  useEffect(() => {
    const enteringKeys = new Set<string>();
    const exitingKeys = new Set<string>();

    for (const entry of entries) {
      if (entry.phase === 'entering') enteringKeys.add(entry.key);
      if (entry.phase === 'exiting') exitingKeys.add(entry.key);
    }

    // Cancel stale exit timers if an item re-entered before unmounting.
    for (const [key, timer] of exitTimersRef.current.entries()) {
      if (!exitingKeys.has(key)) {
        window.clearTimeout(timer);
        exitTimersRef.current.delete(key);
      }
    }

    // Cancel stale enter frames if an item left before finishing enter promotion.
    for (const [key, handle] of enterFramesRef.current.entries()) {
      if (!enteringKeys.has(key)) {
        window.cancelAnimationFrame(handle.raf1);
        if (handle.raf2 !== undefined) window.cancelAnimationFrame(handle.raf2);
        enterFramesRef.current.delete(key);
      }
    }

    // Promote entering cards from 'entering' -> 'entered' after initial 0fr paint.
    for (const key of enteringKeys) {
      if (enterFramesRef.current.has(key)) continue;
      const handle: { raf1: number; raf2?: number } = {
        raf1: window.requestAnimationFrame(() => {
          handle.raf2 = window.requestAnimationFrame(() => {
            enterFramesRef.current.delete(key);
            setEntries((current) =>
              current.map((entry) =>
                entry.key === key && entry.phase === 'entering'
                  ? { ...entry, phase: 'entered' }
                  : entry
              )
            );
          });
        }),
      };
      enterFramesRef.current.set(key, handle);
    }

    // Remove exiting cards once their CSS collapse/fade transition finishes.
    for (const key of exitingKeys) {
      if (exitTimersRef.current.has(key)) continue;
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(key);
        setEntries((current) =>
          current.filter((entry) => !(entry.key === key && entry.phase === 'exiting'))
        );
      }, exitDurationMs);
      exitTimersRef.current.set(key, timer);
    }
  }, [entries, exitDurationMs]);

  useEffect(() => {
    const exitTimers = exitTimersRef.current;
    const enterFrames = enterFramesRef.current;
    return () => {
      for (const timer of exitTimers.values()) {
        window.clearTimeout(timer);
      }
      exitTimers.clear();
      for (const handle of enterFrames.values()) {
        window.cancelAnimationFrame(handle.raf1);
        if (handle.raf2 !== undefined) window.cancelAnimationFrame(handle.raf2);
      }
      enterFrames.clear();
    };
  }, []);

  if (entries.length === 0) {
    return emptyState ? <div className="ride-card-initial-enter">{emptyState}</div> : null;
  }

  const spacingClass =
    itemSpacing === 'md'
      ? 'ride-card-slot-spaced-md'
      : itemSpacing === 'sm'
        ? 'ride-card-slot-spaced-sm'
        : '';
  const dividerClass = divided ? 'ride-card-slot-divided' : '';

  return (
    <div className={className}>
      {entries.map((entry) => (
        <div
          key={entry.key}
          data-card-state={entry.phase}
          aria-hidden={entry.phase === 'exiting' ? true : undefined}
          className={`ride-card-slot ${spacingClass} ${dividerClass} ${
            entry.initial ? 'ride-card-initial-enter' : ''
          }`}
        >
          <div className="ride-card-slot-inner">{renderItem(entry.item, entry.phase)}</div>
        </div>
      ))}
    </div>
  );
}

interface AnimatedRideCardPresenceProps<T> {
  item: T | null;
  getKey: (item: T) => string;
  renderItem: (item: T, state: RideCardAnimationState) => React.ReactNode;
  emptyState?: React.ReactNode;
  className?: string;
  exitDurationMs?: number;
}

/**
 * Single-slot presence wrapper for active dispatch or queued ride cards.
 * Smoothly animates enter when a ride occupies the slot, cross-transitions when
 * the ride ID changes, and collapses cleanly when the ride leaves the slot.
 */
export function AnimatedRideCardPresence<T>({
  item,
  getKey,
  renderItem,
  emptyState,
  className,
  exitDurationMs = 250,
}: AnimatedRideCardPresenceProps<T>) {
  const items = useMemo(() => (item ? [item] : []), [item]);
  return (
    <AnimatedRideCardList
      items={items}
      getKey={getKey}
      renderItem={renderItem}
      emptyState={emptyState}
      className={className}
      exitDurationMs={exitDurationMs}
    />
  );
}
