import React from "react";
import { Button as HexButton } from "./hexagon/components/Button/Button.jsx";
import { Card as HexCard } from "./hexagon/components/Card/Card.jsx";
import { Badge } from "./hexagon/components/Badge/Badge.jsx";
import { runLabels } from "./model.mjs";

const buttonVariants = { primary: "primary", secondary: "neutral", danger: "danger", plain: "quiet" };

export function Button({ children, variant = "secondary", type = "button", className = "", ...props }) {
  return <HexButton {...props} type={type} variant={buttonVariants[variant]} size="small"
    className={`button ${className}`}>{children}</HexButton>;
}

export function Card({ children, className = "", ...props }) {
  return <HexCard elevation="none" padding="none" {...props} className={`card ${className}`}>{children}</HexCard>;
}

const tones = {
  running: "success", done: "success", online: "success", queued: "primary",
  waiting_for_brain: "warning", waiting_for_agent: "warning", awaiting_approval: "warning",
  scheduled: "info", failed: "error", killed: "error",
};

export function Status({ state, children }) {
  return <Badge size="medium" variant="subtle" color={tones[state] ?? "neutral"} className="status">
    <span className="status-dot" aria-hidden="true" />{children ?? runLabels[state] ?? state}
  </Badge>;
}

export function Heading({ title, description, action, back }) {
  return <header className="heading">
    <div>{back && <a className="back" href={back.href}>‹ {back.label}</a>}
      <h1 tabIndex="-1">{title}</h1>{description && <p>{description}</p>}
    </div>
    {action && <div className="heading-actions">{action}</div>}
  </header>;
}

export function Field({ label, hint, children }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function ErrorText({ message }) {
  return message ? <div className="error" role="alert">{message}</div> : null;
}

export function Empty({ title, children, action }) {
  return <div className="empty"><div className="empty-mark" aria-hidden="true"><i /><i /><i /></div>
    <h2>{title}</h2>{children && <p>{children}</p>}{action}</div>;
}
