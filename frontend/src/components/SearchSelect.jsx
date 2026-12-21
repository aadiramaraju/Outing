import { useEffect, useId, useMemo, useRef, useState } from "react";
import "../search-select.css";

/**
 * Searchable dropdown.
 * options: [{ value, label, hint?, disabled? }]
 */
export default function SearchSelect({
  value, onChange, options, placeholder = "Select…", searchPlaceholder = "Type to search…",
  emptyText = "No matches found", disabled = false, invalid = false, className = "", ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();

  const selected = options.find((option) => String(option.value) === String(value ?? ""));
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return options;
    return options.filter((option) => `${option.label} ${option.hint || ""}`.toLowerCase().includes(term));
  }, [options, query]);

  useEffect(() => {
    if (!open) return undefined;
    function handlePointer(event) {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener("mousedown", handlePointer);
    return () => document.removeEventListener("mousedown", handlePointer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const index = options.findIndex((option) => String(option.value) === String(value ?? ""));
    setActive(index >= 0 ? index : 0);
    requestAnimationFrame(() => {
      // Near the bottom of the screen, scroll so the whole list (opening downward) is visible.
      rootRef.current?.querySelector(".ss-menu")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      // On phones don't pop the keyboard up over the list; tap the search box to type.
      if (!window.matchMedia("(pointer: coarse)").matches) searchRef.current?.focus({ preventScroll: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function choose(option) {
    if (!option || option.disabled) return;
    onChange(String(option.value));
    setOpen(false);
    rootRef.current?.querySelector(".ss-trigger")?.focus();
  }

  function move(step) {
    if (!filtered.length) return;
    let next = active;
    for (let i = 0; i < filtered.length; i += 1) {
      next = (next + step + filtered.length) % filtered.length;
      if (!filtered[next].disabled) break;
    }
    setActive(next);
  }

  function onSearchKey(event) {
    if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
    else if (event.key === "Enter") { event.preventDefault(); choose(filtered[active]); }
    else if (event.key === "Escape") { event.preventDefault(); setOpen(false); rootRef.current?.querySelector(".ss-trigger")?.focus(); }
    else if (event.key === "Tab") setOpen(false);
  }

  function onTriggerKey(event) {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); setOpen(true); }
  }

  return <div ref={rootRef} className={`ss${open ? " ss-open" : ""}${disabled ? " ss-disabled" : ""}${invalid ? " ss-invalid" : ""} ${className}`}>
    <button type="button" className="ss-trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
      onClick={() => setOpen((current) => !current)} onKeyDown={onTriggerKey}>
      <span className={selected ? "ss-value" : "ss-placeholder"}>
        {selected ? <>{selected.label}{selected.hint && <small>{selected.hint}</small>}</> : placeholder}
      </span>
      <svg className="ss-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 7.5 10 12l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {open && <div className="ss-menu">
      <div className="ss-search">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="m13.2 13.2 3.3 3.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        <input ref={searchRef} value={query} placeholder={searchPlaceholder} onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onSearchKey} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" />
      </div>
      <ul ref={listRef} id={listId} role="listbox" className="ss-options">
        {!filtered.length && <li className="ss-empty">{emptyText}</li>}
        {filtered.map((option, index) => {
          const isSelected = String(option.value) === String(value ?? "");
          return <li key={option.value} data-index={index} role="option" aria-selected={isSelected} aria-disabled={option.disabled || undefined}
            className={`ss-option${index === active ? " ss-active" : ""}${isSelected ? " ss-selected" : ""}${option.disabled ? " ss-option-disabled" : ""}`}
            onMouseEnter={() => !option.disabled && setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
            <span><strong>{option.label}</strong>{option.hint && <small>{option.hint}</small>}</span>
            {isSelected && <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
          </li>;
        })}
      </ul>
    </div>}
  </div>;
}
