/** @jsxImportSource preact */
/**
 * Indexed / continuous range scrubber built on native `<input type="range">`
 * with optional discrete event markers, Prev/Next step buttons, and quick-jump
 * action buttons.
 *
 * Pure controlled Preact primitive: the caller owns `value`, formatted labels,
 * and marker positions (`positionPct`).
 *
 * @module
 */

import type { JSX } from "preact";
import { useId } from "preact/hooks";
import { Button, Toolbar } from "./components.tsx";
import type { SeriesChartTone } from "./plots.tsx";

export interface RangeScrubberMarker {
  readonly id?: string;
  /** Caller-supplied horizontal offset percentage in `[0, 100]`. */
  readonly positionPct: number;
  /** Semantic or categorical theme tone (default `"accent"`). */
  readonly tone?: SeriesChartTone;
  /** Optional explicit CSS color or custom property (overrides `tone`). */
  readonly color?: string;
  /** Emphasize marker height for primary milestones (default `false`). */
  readonly emphasized?: boolean;
}

export interface RangeScrubberAction {
  readonly id: string;
  readonly label: string;
  /** Value emitted via `onChange` when activated. */
  readonly value: number;
  readonly title?: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
}

export interface RangeScrubberProps {
  /** Visible heading bound to the `<input type="range">` via `<label for=...>`. */
  readonly label: string;
  /** Accessible name of the range input (defaults to `label`). */
  readonly ariaLabel?: string;
  /** Caller-formatted `aria-valuetext` including units. */
  readonly valueText: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  /** Optional lower-bound label below the track. */
  readonly minLabel?: string;
  /** Optional center annotation below the track (e.g. sample count). */
  readonly centerLabel?: string;
  /** Optional upper-bound label below the track. */
  readonly maxLabel?: string;
  /** Optional discrete event markers aligned below the range track. */
  readonly markers?: readonly RangeScrubberMarker[];
  /** Optional quick-jump buttons shown in the header toolbar (hidden when `compact` is true). */
  readonly actions?: readonly RangeScrubberAction[];
  /** Render Prev / Next stepping buttons in the header toolbar (default `true`). */
  readonly showStepButtons?: boolean;
  readonly prevLabel?: string;
  readonly nextLabel?: string;
  readonly prevTitle?: string;
  readonly nextTitle?: string;
  /** Accessible label for the step/jump toolbar (default `"Range controls"`). */
  readonly toolbarLabel?: string;
  /** Compact narrow-tier mode: hides quick-jump `actions` while keeping Prev/Next and track. */
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (nextValue: number) => void;
  readonly className?: string;
}

/** Accessible range scrubber with Prev/Next stepping, quick-jump buttons, and event markers. */
export function RangeScrubber({
  label,
  ariaLabel,
  valueText,
  value,
  min,
  max,
  step = 1,
  minLabel,
  centerLabel,
  maxLabel,
  markers = [],
  actions = [],
  showStepButtons = true,
  prevLabel = "Prev",
  nextLabel = "Next",
  prevTitle = "Previous",
  nextTitle = "Next",
  toolbarLabel = "Range controls",
  compact = false,
  disabled = false,
  onChange,
  className,
}: RangeScrubberProps): JSX.Element {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(value)) {
    throw new TypeError("RangeScrubber min, max, and value must be finite numbers");
  }
  if (max < min) {
    throw new RangeError("RangeScrubber max must be greater than or equal to min");
  }
  if (!Number.isFinite(step) || step <= 0) {
    throw new RangeError("RangeScrubber step must be a positive finite number");
  }
  for (const marker of markers) {
    if (!Number.isFinite(marker.positionPct)) {
      throw new TypeError("RangeScrubber marker positionPct must be finite");
    }
    if (marker.positionPct < 0 || marker.positionPct > 100) {
      throw new RangeError("RangeScrubber marker positionPct must be within [0, 100]");
    }
  }

  const inputId = useId();
  const clamped = Math.max(min, Math.min(max, value));
  const span = max - min;
  const progressPct = span > 0 ? Math.round(((clamped - min) / span) * 1000) / 10 : 100;
  const isDisabled = disabled || span === 0;
  const visibleActions = compact ? [] : actions;
  const hasToolbar = showStepButtons || visibleActions.length > 0;
  const hasBounds = minLabel !== undefined || centerLabel !== undefined || maxLabel !== undefined;

  const stepBy = (delta: number) => {
    const next = Math.max(min, Math.min(max, clamped + delta));
    onChange(Number.isInteger(step) ? Math.round(next) : next);
  };

  return (
    <div
      class={classes("mcp-view-scrubber", className)}
      data-compact={String(compact)}
    >
      <div class="mcp-view-scrubber-header">
        <label class="mcp-view-scrubber-heading" for={inputId}>
          {label}
        </label>
        {hasToolbar && (
          <Toolbar label={toolbarLabel} className="mcp-view-scrubber-actions">
            {showStepButtons && (
              <>
                <Button
                  disabled={isDisabled || clamped <= min}
                  title={prevTitle}
                  onClick={() => stepBy(-step)}
                >
                  {prevLabel}
                </Button>
                <Button
                  disabled={isDisabled || clamped >= max}
                  title={nextTitle}
                  onClick={() => stepBy(step)}
                >
                  {nextLabel}
                </Button>
              </>
            )}
            {visibleActions.map((action) => (
              <Button
                key={action.id}
                pressed={action.pressed}
                disabled={disabled || action.disabled}
                title={action.title}
                onClick={() => onChange(action.value)}
              >
                {action.label}
              </Button>
            ))}
          </Toolbar>
        )}
      </div>
      <div class="mcp-view-scrubber-track-wrap">
        <input
          id={inputId}
          type="range"
          class="mcp-view-scrubber-input"
          min={min}
          max={max}
          step={step}
          value={clamped}
          disabled={isDisabled}
          aria-label={ariaLabel ?? label}
          aria-valuetext={valueText}
          style={{ "--mcp-view-scrubber-progress": `${progressPct}%` }}
          onInput={(event) => {
            const next = Number.parseFloat(event.currentTarget.value);
            if (Number.isFinite(next)) onChange(next);
          }}
        />
        {markers.length > 0 && (
          <div class="mcp-view-scrubber-markers" aria-hidden="true">
            {markers.map((marker, idx) => {
              const style: Record<string, string> = {
                left: `${marker.positionPct}%`,
              };
              if (marker.color) {
                style["--mcp-view-scrubber-marker-bg"] = marker.color;
              }
              return (
                <span
                  key={marker.id ?? `m-${idx}`}
                  class="mcp-view-scrubber-marker"
                  data-tone={marker.tone ?? "accent"}
                  data-emphasized={marker.emphasized ? "true" : undefined}
                  style={style}
                />
              );
            })}
          </div>
        )}
      </div>
      {hasBounds && (
        <div class="mcp-view-scrubber-bounds" aria-hidden="true">
          <span>{minLabel ?? ""}</span>
          {centerLabel !== undefined && <span>{centerLabel}</span>}
          <span>{maxLabel ?? ""}</span>
        </div>
      )}
    </div>
  );
}

function classes(...names: ReadonlyArray<string | undefined>): string {
  return names.filter(Boolean).join(" ");
}
