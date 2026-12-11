import { LARGE_BARS, SMALL_BARS, SMALL_MARK_MAX } from "./delErpMark";
import styles from "./DelErpLogo.module.css";

interface DelErpMarkProps {
  /** Width and height in px. At 40 px and below the mark has three thicker bars. */
  size?: number;
  /** The ground it stands on; "auto" follows the app's theme. */
  tone?: "auto" | "dark" | "light";
  /** Accessible name; leave out where the name stands next to it. */
  label?: string;
}

/** The DEL ERP mark: ledger lines in the shape of a D. */
export function DelErpMark({ size = 28, tone = "auto", label }: DelErpMarkProps) {
  const bars = size <= SMALL_MARK_MAX ? SMALL_BARS : LARGE_BARS;
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={`${styles.mark} ${styles[tone]}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {bars.map((bar) => (
        <rect key={bar.y} x={14} y={bar.y} width={bar.width} height={bar.height} rx={bar.height / 2} className={bar.accent ? styles.accent : styles.bar} />
      ))}
    </svg>
  );
}

/** The name as type: "DEL" bold, "ERP" lighter and green. */
export function DelErpWordmark({ tone = "auto" }: Pick<DelErpMarkProps, "tone">) {
  return (
    <span className={`${styles.wordmark} ${styles[tone]}`}>
      DEL <span className={styles.erp}>ERP</span>
    </span>
  );
}

/** Mark and name side by side. */
export function DelErpLogo({ size = 40, tone = "auto" }: Omit<DelErpMarkProps, "label">) {
  return (
    <span className={styles.lockup} style={{ fontSize: size * 0.56 }}>
      <DelErpMark size={size} tone={tone} />
      <DelErpWordmark tone={tone} />
    </span>
  );
}
