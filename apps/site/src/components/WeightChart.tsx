import { buildChartLayout, type WeightChartData } from '@wellness/weight'

export function WeightChart({ chart }: { chart: WeightChartData }) {
  if (chart.points.length === 0) {
    return (
      <div
        className="rounded-xl border border-neutral-200 bg-white p-4 text-sm text-neutral-600"
        data-testid="weight-chart-empty"
      >
        No weigh-ins in the last 90 days.
      </div>
    )
  }

  const layout = buildChartLayout(chart, 340, 190)
  const latest = layout.latestPoint
  const polylinePoints = layout.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const ariaLabel =
    layout.points.length === 1 && latest
      ? `Weight over the last 90 days: 1 weigh-in at ${latest.weightLbs.toFixed(1)} lb on ${latest.label}`
      : `Weight over the last 90 days: ${layout.points.length} weigh-ins, latest ${latest ? `${latest.weightLbs.toFixed(1)} lb` : ''}`

  return (
    <div className="rounded-xl border border-neutral-200 bg-white px-2 py-2.5">
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="block h-auto w-full"
        role="img"
        aria-label={ariaLabel}
        data-testid="weight-chart"
      >
        {layout.yTicks.map((tick) => (
          <g key={tick.value}>
            <line
              x1={layout.plotLeft}
              x2={layout.plotRight}
              y1={tick.y}
              y2={tick.y}
              stroke="#e5e5e5"
            />
            <text
              x={layout.plotLeft - 6}
              y={tick.y + 4}
              textAnchor="end"
              fontSize="11"
              fill="#525252"
            >
              {tick.label}
            </text>
          </g>
        ))}

        {layout.xTicks.map((tick, index) => (
          <text
            key={tick.day}
            x={tick.x}
            y={layout.height - 8}
            textAnchor={index === 0 ? 'start' : index === layout.xTicks.length - 1 ? 'end' : 'middle'}
            fontSize="11"
            fill="#525252"
          >
            {tick.label}
          </text>
        ))}

        {layout.points.length >= 2 ? (
          <polyline
            fill="none"
            stroke="#4f46e5"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polylinePoints}
          />
        ) : null}

        {layout.points.map((point, index) => {
          const isLatest = index === layout.points.length - 1
          return (
            <circle
              key={point.day}
              cx={point.x}
              cy={point.y}
              r={isLatest ? 5 : 3}
              fill="#4f46e5"
              stroke="#ffffff"
              strokeWidth={isLatest ? 2 : 1}
            >
              <title>
                {point.label}: {point.weightLbs.toFixed(1)} lb
              </title>
            </circle>
          )
        })}

        {latest ? (
          <text
            x={latest.x + 8}
            y={latest.y + 4}
            textAnchor="start"
            fontSize="11"
            fontWeight="600"
            fill="#171717"
            data-testid="weight-chart-latest-label"
          >
            {latest.weightLbs.toFixed(1)}
          </text>
        ) : null}
      </svg>
    </div>
  )
}
