import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

export default {
  darkMode: ["class"],
  content: [
    "./app/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
  ],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          '"Helvetica Neue"',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          "Arial",
          "sans-serif",
        ],
        mono: [
          '"SFMono-Regular"',
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace",
        ],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        surface: {
          DEFAULT: "hsl(var(--surface))",
          foreground: "hsl(var(--surface-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
        /* Snapflare Studio clean-engineering tokens (OKLCH channels for full Tailwind v3 /opacity support) */
        gallery: {
          paper: "oklch(var(--gallery-paper-ch) / <alpha-value>)",
          "paper-deep": "oklch(var(--gallery-paper-deep-ch) / <alpha-value>)",
          surface: "oklch(var(--gallery-surface-ch) / <alpha-value>)",
          ink: "oklch(var(--gallery-ink-ch) / <alpha-value>)",
          stone: "oklch(var(--gallery-stone-ch) / <alpha-value>)",
          line: "oklch(var(--gallery-line-ch) / <alpha-value>)",
          "dark-line": "var(--gallery-dark-line)",
          night: "oklch(var(--gallery-night-ch) / <alpha-value>)",
          charcoal: "oklch(var(--gallery-charcoal-ch) / <alpha-value>)",
        },
        "tech-blue": {
          DEFAULT: "oklch(var(--tech-blue-ch) / <alpha-value>)",
          glow: "oklch(var(--tech-blue-glow-ch) / <alpha-value>)",
          soft: "oklch(var(--tech-blue-soft-ch) / <alpha-value>)",
        },
        "status-online": "oklch(var(--status-online-ch) / <alpha-value>)",
        label: {
          red: "oklch(var(--label-red-ch) / <alpha-value>)",
          yellow: "oklch(var(--label-yellow-ch) / <alpha-value>)",
          green: "oklch(var(--label-green-ch) / <alpha-value>)",
          blue: "oklch(var(--label-blue-ch) / <alpha-value>)",
          purple: "oklch(var(--label-purple-ch) / <alpha-value>)",
        },
      },
      boxShadow: {
        xs: "0 1px 2px 0 oklch(0.22 0.05 265 / 0.06)",
        float: "var(--shadow-float)",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      transitionTimingFunction: {
        "studio-out": "cubic-bezier(0.23, 1, 0.32, 1)",
        "studio-drawer": "cubic-bezier(0.32, 0.72, 0, 1)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
