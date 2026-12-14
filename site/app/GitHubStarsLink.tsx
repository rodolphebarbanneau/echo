"use client";

import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { repository } from "../lib/releases";
import { readStars } from "../lib/stars";

const number = new Intl.NumberFormat("en-US");

export function GitHubStarsLink({ initialCount }: { initialCount: number }) {
  const [count, setCount] = useState(initialCount);
  useEffect(() => {
    let active = true;
    void readStars().then((value) => {
      if (active && value !== null) setCount(value);
    });
    return () => {
      active = false;
    };
  }, []);

  const formatted = number.format(count);
  return (
    <a
      className="nav-stars"
      href={repository}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Echo on GitHub, ${formatted} ${count === 1 ? "star" : "stars"}`}
    >
      <Star aria-hidden="true" size={14} fill="currentColor" />
      <span className="nav-stars-label">GitHub</span>
      <strong className="nav-stars-count">{formatted}</strong>
    </a>
  );
}
