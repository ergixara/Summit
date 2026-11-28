import React from "react";
import { isMeasured } from "../lib/measurements";

interface SparklineProps {
  data: (number | null)[];
  width?: number;
  height?: number;
  color?: string;
}

export const Sparkline: React.FC<SparklineProps> = ({
  data,
  width = 100,
  height = 30,
  color = "#3b82f6",
}) => {
  if (!data || data.length < 2) return null;

  const recorded = data.filter(isMeasured);
  if (!recorded.length) return null;
  const min = Math.min(...recorded);
  const max = Math.max(...recorded);
  const range = max - min || 1;

  const points = data
    .map((val, i) => {
      if (!isMeasured(val)) return "";
      const x = (i / (data.length - 1)) * width;
      const y = height - ((val - min) / range) * height;
      return `${i === 0 || !isMeasured(data[i - 1]) ? "M" : "L"}${x},${y}`;
    })
    .join(" ");

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="overflow-visible"
      aria-hidden="true"
    >
      <path
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
        d={points}
      />
    </svg>
  );
};
