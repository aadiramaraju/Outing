import { useEffect, useId, useMemo, useRef, useState } from "react";
import "../search-select.css";

/**
 * Searchable multi-select with tick boxes. Stays open while picking.
 * value: array of option values (strings); options: [{ value, label, hint?, disabled? }]
 */
export default function MultiSearchSelect({
  value = [], onChange, options, placeholder = "Select…", searchPlaceholder = "Type to search…",
  emptyText = "No matches found", disabled = false, summary, ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();
  const selected = new Set(value.map(String));

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return options;
    return options.filter((option) => `${option.label} ${option.hint || ""}`.toLowerCase().includes(term));
  }, [options, query]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => { if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false); };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    requestAnimationFrame(() => {
      // Near the bottom of the screen, scroll so the whole list (opening downward) is visible.
      rootRef.current?.querySelector(".ss-menu")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      // On phones don't pop the keyboard up over the list; tap the search box to type.
      if (!window.matchMedia("(pointer: coarse)").matches) searchRef.current?.focus({ preventScroll: true });
    });
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function toggle(option) {
    if (!option) return;
    const key = String(option.value);
    if (selected.has(key)) onChange(value.filter((item) => String(item) !== key));
    else if (!option.disabled) onChange([...value.map(String), key]);
  }

  function onSearchKey(event) {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(filtered.length - 1, index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); toggle(filtered[active]); }
    else if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
    else if (event.key === "Tab") setOpen(false);
  }

  const label = summary ?? (value.length ? `${value.length} selected` : "");

  return <div ref={rootRef} className={`ss ss-multi${open ? " ss-open" : ""}${disabled ? " ss-disabled" : ""}`}>
    <button type="button" className="ss-trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
      onClick={() => setOpen((current) => !current)}
      onKeyDown={(event) => { if (["ArrowDown", "Enter", " "].includes(event.key)) { event.preventDefault(); setOpen(true); } }}>
      <span className={label ? "ss-value" : "ss-placeholder"}>{label || placeholder}</span>
      <svg className="ss-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 7.5 10 12l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {open && <div className="ss-menu">
      <div className="ss-search">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        <input ref={searchRef} value={query} placeholder={searchPlaceholder} onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onSearchKey} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" />
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-multiselectable="true" className="ss-options">
        {!filtered.length && <li className="ss-empty">{emptyText}</li>}
        {filtered.map((option, index) => {
          const isSelected = selected.has(String(option.value));
          const isDisabled = option.disabled && !isSelected;
          return <li key={option.value} data-index={index} role="option" aria-selected={isSelected} aria-disabled={isDisabled || undefined}
            className={`ss-option ss-check-option${index === active ? " ss-active" : ""}${isSelected ? " ss-selected" : ""}${isDisabled ? " ss-option-disabled" : ""}`}
            onMouseEnter={() => setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => toggle(option)}>
            <span className={`ss-checkbox${isSelected ? " is-checked" : ""}`} aria-hidden="true">
              {isSelected && <svg viewBox="0 0 20 20"><path d="m5 10.5 3.2 3.2L15 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>}
            </span>
            <span><strong>{option.label}</strong>{option.hint && <small>{option.hint}</small>}</span>
          </li>;
        })}
      </ul>
      <div className="ss-multi-foot"><span>{value.length} selected</span><button type="button" onClick={() => setOpen(false)}>Done</button></div>
    </div>}
  </div>;
}
