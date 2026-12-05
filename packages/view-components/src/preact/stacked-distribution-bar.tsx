/** @jsxImportSource preact */
/**
 * Multi-row 100% stacked horizontal distribution bar with optional interactive
 * category selection and shared legend.
 *
 * Pure presentation: every percentage share, label, and inline caption is
 * caller-supplied. Focus state is controlled by the caller (`focusedId`).
 *
 * @module
 */

import type { JSX } from "preact";
import type { SeriesChartTone } from "./plots.tsx";

export interface StackedDistributionSegment {
  /** Stable identifier shared across rows and legend (matched by `focusedId` / `onSelect`). */
  readonly id: string;
  /** Human-readable category label. */
  readonly label: string;
  /** Caller-supplied percentage share in `[0, 100]`. */
  readonly sharePct: number;
  /** Caller-formatted percentage string (e.g. `"34.2%"`), used in accessible labels and tooltips. */
  readonly shareLabel: string;
  /** Optional caller-formatted quantity string (e.g. `"14m 20s"`, `"1,240 mm"`). */
  readonly valueLabel?: string;
  /** Optional caller-formatted short caption rendered inside the segment when wide enough. */
  readonly inlineLabel?: string;
  /** Semantic or categorical theme tone. */
  readonly tone?: SeriesChartTone;
  /** Optional explicit CSS color or custom property (overrides `tone`). */
  readonly color?: string;
  /** Optional explicit tooltip text; defaults to `label: shareLabel` (+ `valueLabel`). */
  readonly title?: string;
}

export interface StackedDistributionRow {
  readonly id: string;
  readonly label: string;
  readonly segments: readonly StackedDistributionSegment[];
}

export interface StackedDistributionLegendItem {
  readonly id: string;
  readonly label: string;
  readonly tone?: SeriesChartTone;
  readonly color?: string;
}

export interface StackedDistributionBarProps {
  /** Accessible name of the distribution figure. */
  readonly label: string;
  /** One or more rows of proportional segments. */
  readonly rows: readonly StackedDistributionRow[];
  /** Explicit legend entries; when omitted, deduplicated automatically from `rows`. */
  readonly legend?: readonly StackedDistributionLegendItem[];
  /** Whether to render the shared legend below the rows (default `true`). */
  readonly showLegend?: boolean;
  /** Accessible name for the legend group (default `"Distribution legend"`). */
  readonly legendLabel?: string;
  /** Controlled active category identifier (`null` / `undefined` = none focused). */
  readonly focusedId?: string | null;
  /** Selection handler; when omitted, segments and legend render as static read-only marks. */
  readonly onSelect?: (id: string) => void;
  readonly className?: string;
}

/** Stacked 100% horizontal distribution bars comparing proportional shares across rows. */
export function StackedDistributionBar({
  label,
  rows,
  legend,
  showLegend = true,
  legendLabel = "Distribution legend",
  focusedId = null,
  onSelect,
  className,
}: StackedDistributionBarProps): JSX.Element {
  for (const row of rows) {
    for (const seg of row.segments) {
      if (!Number.isFinite(seg.sharePct)) {
        throw new TypeError(
          `StackedDistributionBar segment "${seg.id}" sharePct must be finite`,
        );
      }
      if (seg.sharePct < 0 || seg.sharePct > 100) {
        throw new RangeError(
          `StackedDistributionBar segment "${seg.id}" sharePct must be within [0, 100]`,
        );
      }
    }
  }

  const legendItems: readonly StackedDistributionLegendItem[] = legend ??
    deriveLegend(rows);

  return (
    <figure
      class={classes("mcp-view-stacked-bar", className)}
      aria-label={label}
    >
      <div class="mcp-view-stacked-bar-rows">
        {rows.map((row) => (
          <div class="mcp-view-stacked-bar-row" key={row.id}>
            <span class="mcp-view-stacked-bar-row-label">{row.label}</span>
            <div
              class="mcp-view-stacked-bar-track"
              role="group"
              aria-label={`${row.label} distribution`}
            >
              {row.segments.map((seg) => {
                const isFocused = focusedId !== null && focusedId === seg.id;
                const isDimmed = focusedId !== null && !isFocused;
                const title = seg.title ??
                  (seg.valueLabel
                    ? `${seg.label}: ${seg.shareLabel} (${seg.valueLabel})`
                    : `${seg.label}: ${seg.shareLabel}`);
                const style: Record<string, string> = {
                  width: `${seg.sharePct}%`,
                };
                if (seg.color) {
                  style["--mcp-view-stacked-segment-bg"] = seg.color;
                }

                const content = seg.inlineLabel
                  ? (
                    <span class="mcp-view-stacked-bar-segment-label">
                      {seg.inlineLabel}
                    </span>
                  )
                  : null;

                if (onSelect) {
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      class="mcp-view-stacked-bar-segment"
                      data-tone={seg.tone ?? "accent"}
                      data-focused={String(isFocused)}
                      data-dimmed={String(isDimmed)}
                      aria-label={title}
                      aria-pressed={isFocused}
                      style={style}
                      title={title}
                      onClick={() => onSelect(seg.id)}
                    >
                      {content}
                    </button>
                  );
                }

                return (
                  <span
                    key={seg.id}
                    class="mcp-view-stacked-bar-segment"
                    data-tone={seg.tone ?? "accent"}
                    data-focused={String(isFocused)}
                    data-dimmed={String(isDimmed)}
                    style={style}
                    title={title}
                  >
                    {content}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {showLegend && legendItems.length > 0 && (
        <div
          class="mcp-view-stacked-bar-legend"
          role="group"
          aria-label={legendLabel}
        >
          {legendItems.map((item) => {
            const isFocused = focusedId !== null && focusedId === item.id;
            const isDimmed = focusedId !== null && !isFocused;
            const swatchStyle = item.color
              ? { "--mcp-view-stacked-segment-bg": item.color }
              : undefined;

            const inner = (
              <>
                <span
                  class="mcp-view-stacked-bar-swatch"
                  data-tone={item.tone ?? "accent"}
                  style={swatchStyle}
                  aria-hidden="true"
                />
                <span>{item.label}</span>
              </>
            );

            if (onSelect) {
              return (
                <button
                  key={item.id}
                  type="button"
                  class="mcp-view-stacked-bar-legend-item"
                  data-focused={String(isFocused)}
                  data-dimmed={String(isDimmed)}
                  aria-pressed={isFocused}
                  onClick={() => onSelect(item.id)}
                >
                  {inner}
                </button>
              );
            }

            return (
              <span
                key={item.id}
                class="mcp-view-stacked-bar-legend-item"
                data-focused={String(isFocused)}
                data-dimmed={String(isDimmed)}
              >
                {inner}
              </span>
            );
          })}
        </div>
      )}
    </figure>
  );
}

function deriveLegend(
  rows: readonly StackedDistributionRow[],
): StackedDistributionLegendItem[] {
  const seen = new Set<string>();
  const items: StackedDistributionLegendItem[] = [];
  for (const row of rows) {
    for (const seg of row.segments) {
      if (seen.has(seg.id)) continue;
      seen.add(seg.id);
      items.push({
        id: seg.id,
        label: seg.label,
        tone: seg.tone,
        color: seg.color,
      });
    }
  }
  return items;
}

function classes(...names: ReadonlyArray<string | undefined>): string {
  return names.filter(Boolean).join(" ");
}
