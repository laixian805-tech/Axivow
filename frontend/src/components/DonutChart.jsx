import React from 'react';

export default function DonutChart({
  segments = [],
  centerValue = '0',
  centerLabel = '',
  size = 112,
  strokeWidth = 11,
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = segments.reduce((sum, s) => sum + Math.max(0, Number(s.value) || 0), 0);

  let offset = 0;
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#eef2f7"
          strokeWidth={strokeWidth}
        />
        {total > 0 &&
          segments
            .filter((s) => (Number(s.value) || 0) > 0)
            .map((seg, idx) => {
              const frac = (Number(seg.value) || 0) / total;
              const dash = frac * circumference;
              const currentOffset = offset;
              offset += dash;
              return (
                <circle
                  key={seg.key || idx}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${dash} ${circumference - dash}`}
                  strokeDashoffset={-currentOffset}
                  strokeLinecap="butt"
                  transform={`rotate(-90 ${size / 2} ${size / 2})`}
                />
              );
            })}
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          pointerEvents: 'none',
        }}
      >
        <div
          className="tabular"
          style={{ fontSize: 22, fontWeight: 700, color: '#0a1733', lineHeight: 1.1 }}
        >
          {centerValue}
        </div>
        {centerLabel ? (
          <div style={{ fontSize: 10.5, color: '#8a97ad', marginTop: 2 }}>{centerLabel}</div>
        ) : null}
      </div>
    </div>
  );
}
