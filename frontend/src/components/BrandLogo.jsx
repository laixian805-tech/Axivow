import React from 'react';

export default function BrandLogo({ size = 28, showWordmark = true, dark = false, subtitle = null }) {
  const gradId = `axv-grad-${size}-${dark ? 'd' : 'l'}`;
  const accentId = `axv-acc-${size}-${dark ? 'd' : 'l'}`;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{ flexShrink: 0, display: 'block' }}
        aria-label="Axivow Logo"
      >
        <defs>
          <linearGradient id={gradId} x1="4" y1="32" x2="32" y2="4" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3d3bf3" />
            <stop offset="55%" stopColor="#4f6ef7" />
            <stop offset="100%" stopColor="#2fd4b5" />
          </linearGradient>
          <linearGradient id={accentId} x1="18" y1="6" x2="31" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2fd4b5" />
            <stop offset="100%" stopColor="#3d3bf3" />
          </linearGradient>
        </defs>
        <rect
          x="1"
          y="1"
          width="34"
          height="34"
          rx="9"
          fill={dark ? 'rgba(13, 27, 54, 0.9)' : '#0a1733'}
          stroke={dark ? 'rgba(141, 243, 220, 0.28)' : 'rgba(61, 59, 243, 0.25)'}
          strokeWidth="1.2"
        />
        {/* Left ascending prism leg */}
        <path
          d="M9.5 27.5L17.4 8.5C17.7 7.8 18.7 7.8 19 8.5L21.3 14.2L15.1 27.5H9.5Z"
          fill={`url(#${gradId})`}
        />
        {/* Right descending wing */}
        <path
          d="M19.8 16.3L22.5 10.6L27.2 27.5H21.9L19.8 16.3Z"
          fill={`url(#${accentId})`}
          opacity="0.92"
        />
        {/* Precision security crossbar */}
        <path
          d="M14.2 22.1H23.1L21.8 25.1H12.9L14.2 22.1Z"
          fill="#8df3dc"
        />
      </svg>
      {showWordmark && (
        <span style={{ display: 'inline-flex', flexDirection: 'column', lineHeight: 1.1 }}>
          <span
            style={{
              fontSize: size >= 32 ? 19 : 15.5,
              fontWeight: 700,
              letterSpacing: '-0.02em',
              color: dark ? '#ffffff' : '#0a1733',
            }}
          >
            Axivow
          </span>
          {subtitle ? (
            <span
              className="mono"
              style={{
                fontSize: 10,
                color: dark ? '#8fa0bf' : '#8a97ad',
                marginTop: 2,
              }}
            >
              {subtitle}
            </span>
          ) : null}
        </span>
      )}
    </span>
  );
}
