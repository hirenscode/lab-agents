import React, { Children, cloneElement, isValidElement, useId, useRef } from "react";
import {
  Accordion, AccordionPanel, Alert, Badge, Button as HexButton, Card as HexCard,
  Dropdown, DropdownItem, EmptyState, FormField, Icon, Modal, NavItem, Spinner, useDesignTokens,
} from "@hirenscode/hexagon-ui";
import { formatEffectReceipt, outcomeLabels, runLabels } from "./model.mjs";

const buttonVariants = { primary: "filled", secondary: "outline", danger: "filled", plain: "text" };

export function Button({ variant = "secondary", size = "small", ...props }) {
  return <HexButton variant={buttonVariants[variant]} color={variant === "danger" ? "error" : "primary"} size={size} {...props} />;
}

export function Card({ elevation = "none", padding = "none", ...props }) {
  return <HexCard elevation={elevation === "dialog" ? "hard" : elevation} padding={padding} {...props} />;
}

const tones = {
  running: "success", done: "success", online: "success", queued: "primary",
  waiting_for_brain: "warning", waiting_for_agent: "warning", awaiting_approval: "warning",
  scheduled: "info", failed: "error", killed: "error",
};

const outcomeTones = {
  completed: "success", answered: "info",
  proposed: "warning", awaiting_approval: "warning", no_action: "warning",
  blocked: "warning", unverified_claim: "warning", partial: "warning",
  failed: "error", skipped: "carbonGray",
};

export function Status({ state, children }) {
  return <Badge size="medium" variant="subtle" color={tones[state] ?? "carbonGray"} className="status">
    {children ?? runLabels[state] ?? state}
  </Badge>;
}

export function Outcome({ outcome }) {
  if (!outcome) return null;
  return <Badge size="medium" variant="subtle" color={outcomeTones[outcome] ?? "carbonGray"} className="status outcome-badge">
    {outcomeLabels[outcome] ?? outcome}
  </Badge>;
}

export function ReceiptChip({ effect }) {
  return <Badge size="small" variant="subtle" color="success" className="receipt-chip">
    ✓ {formatEffectReceipt(effect)}
  </Badge>;
}

// Inline navigation uses Hexagon's link with prose sizing, including native download and target attributes.
export function Link({ children, style, ...props }) {
  return <NavItem {...props} style={{ display: "inline", padding: 0, color: "var(--accent-text)",
    fontFamily: "inherit", fontWeight: "inherit", fontSize: "inherit", whiteSpace: "normal", ...style }}
    onKeyDown={undefined}>{children}</NavItem>;
}

export function Heading({ title, description, action, back }) {
  return <header className="heading">
    <div>{back && <Link className="back" style={{ display: "inline-block" }} href={back.href}>‹ {back.label}</Link>}
      <h1 tabIndex="-1">{title}</h1>{description && <p>{description}</p>}
    </div>
    {action && <div className="heading-actions">{action}</div>}
  </header>;
}

export function Field({ label, hint, children }) {
  const id = useId();
  const hintId = hint ? id + "-hint" : undefined;
  return <FormField className="field" label={label} htmlFor={id}
    helperText={hint ? <span id={hintId}>{hint}</span> : undefined}>
    {Children.map(children, (child) => isValidElement(child) && child.type !== "datalist"
      ? cloneElement(child, { id, "aria-describedby": hintId }) : child)}
  </FormField>;
}

// Dropdown composes focusable Hexagon buttons for choices and keeps the selected value in React state.
export function Choice({ value, options, onChange, placeholder = "Select an option", id, disabled, ...props }) {
  const { theme } = useDesignTokens();
  const selected = options.find((option) => option.value === value);
  const trigger = useRef(null);
  return <Dropdown theme={theme} disabled={disabled || !options.length} className="choice"
    trigger={<HexButton ref={trigger} id={id} size="medium" variant="outline" fullWidth disabled={disabled || !options.length}
      aria-haspopup="true" className="choice-trigger" {...props}>
      {selected?.label ?? placeholder}<Icon name="chevronDown" size={16} aria-hidden="true" />
    </HexButton>}>
    {options.map(({ value: optionValue, label }) => <DropdownItem key={optionValue} type="button"
      aria-pressed={optionValue === value} onClick={() => { onChange(optionValue); trigger.current?.focus(); }}>{label}</DropdownItem>)}
  </Dropdown>;
}

export function Details({ title, children, className = "" }) {
  const { theme } = useDesignTokens();
  const id = useId();
  return <Accordion theme={theme} className={className}>
    <AccordionPanel id={id} title={title}>{children}</AccordionPanel>
  </Accordion>;
}

export function Notice({ children }) {
  const { theme } = useDesignTokens();
  return <Alert theme={theme} type="info" message={children} className="notice" />;
}

export function ErrorText({ message }) {
  const { theme } = useDesignTokens();
  return message ? <Alert theme={theme} type="error" message={message} role="alert" className="error" /> : null;
}

export function Warning({ message }) {
  const { theme } = useDesignTokens();
  return message ? <Alert theme={theme} type="warning" message={message} role="status" className="warning-strip" /> : null;
}

export function Empty({ title, children, action }) {
  return <EmptyState title={title} description={children} action={action} />;
}

export function Loading({ children }) {
  return <div className="loading" role="status"><Spinner size="small" />{children}</div>;
}

export function ConfirmDialog({ title, children, confirmation, onConfirm, onClose }) {
  const { theme } = useDesignTokens();
  return <Modal isOpen theme={theme} size="small" title={title} role="dialog" aria-modal="true"
    aria-label={title} showCloseButton={false} closeOnOverlayClick={false} onClose={onClose}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const focusable = event.currentTarget.querySelectorAll("a[href], button:not([disabled])");
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }}
    footer={<div className="actions end">
      <Button autoFocus onClick={onClose}>Cancel</Button>
      {onConfirm && <Button variant="danger" onClick={onConfirm}>{confirmation}</Button>}
    </div>}>
    {children}
  </Modal>;
}
