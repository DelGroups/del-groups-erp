import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { plainPlaceholder } from "./plainPlaceholder.ts";

export interface NativeOption {
  value: string;
  label: string;
  disabled: boolean;
}

/** The text inside an option ("{code} · {name}" comes as several children). */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

/**
 * The options of a native list field (through arrays, fragments and option groups), so the same
 * field can be shown as a Combobox. The option without a value is the placeholder, shown without dashes.
 */
export function readNativeOptions(children: ReactNode): { options: NativeOption[]; placeholder: string | null; canBeEmpty: boolean } {
  const options: NativeOption[] = [];
  let placeholder: string | null = null;
  let canBeEmpty = false;
  const walk = (nodes: ReactNode) =>
    Children.forEach(nodes, (node) => {
      if (!isValidElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>(node)) return;
      if (node.type === Fragment || node.type === "optgroup") return walk(node.props.children);
      if (node.type !== "option") return;
      const label = textOf(node.props.children).trim();
      const value = String(node.props.value ?? label);
      if (value === "") {
        placeholder ??= plainPlaceholder(label);
        canBeEmpty ||= !node.props.disabled;
      } else options.push({ value, label, disabled: node.props.disabled === true });
    });
  walk(children);
  return { options, placeholder, canBeEmpty };
}
