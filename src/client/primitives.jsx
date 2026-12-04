/** Small token-styled controls shared by the Memory panels. */
import { useId } from 'react';

/**
 * @param {{tone?: 'info'|'error'|'warn', role?: string, children?: React.ReactNode}} props
 */
export function Alert({ tone = 'info', role, children }) {
  const toneClass = tone === 'error' ? 'dm-alertError' : tone === 'warn' ? 'dm-alertWarn' : 'dm-alertInfo';
  return (
    <div className={'dm-alert ' + toneClass} role={role}>
      <div className="dm-alertText">{children}</div>
    </div>
  );
}

/**
 * @param {{tone?: 'error', children?: React.ReactNode, actions?: React.ReactNode}} props
 */
export function AlertWithActions({ tone = 'error', children, actions }) {
  return (
    <div className={'dm-alert ' + (tone === 'error' ? 'dm-alertError' : 'dm-alertInfo')} role="alert">
      <div className="dm-alertText">{children}</div>
      {actions ? <div className="dm-alertActions">{actions}</div> : null}
    </div>
  );
}

/**
 * @param {{label: string, hint?: string, checked: boolean, disabled?: boolean, onChange: (checked: boolean) => void}} props
 */
export function SwitchControl({ label, hint, checked, disabled = false, onChange }) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="dm-switchRow">
      <div className="dm-switchText">
        <span className="dm-fieldLabel" id={labelId}>{label}</span>
        {hint ? <span className="dm-hint" id={hintId}>{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        className="dm-switch"
        disabled={disabled}
        onClick={() => { onChange(!checked); }}
      >
        <span className="dm-switchThumb" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * @param {{label: string, hint?: string, value: string, onChange: (value: string) => void, disabled?: boolean, min?: number, max?: number, error?: string}} props
 */
export function NumberField({ label, hint, value, onChange, disabled = false, min, max, error }) {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  return (
    <div className="dm-field">
      <label className="dm-fieldLabel" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="dm-input"
        type="number"
        inputMode="numeric"
        step="1"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        onChange={(event) => { onChange(event.target.value); }}
      />
      {hint ? <span className="dm-hint" id={hintId}>{hint}</span> : null}
      {error ? <span className="dm-error" id={errorId}>{error}</span> : null}
    </div>
  );
}

/**
 * @param {{legend: string, hint?: string, value: string, options: Array<{value: string, label: string, hint?: string, disabled?: boolean}>, disabled?: boolean, onChange: (value: string) => void}} props
 */
export function RadioGroup({ legend, hint, value, options, disabled = false, onChange }) {
  const name = useId();
  return (
    <fieldset className="dm-radioGroup">
      <legend>{legend}</legend>
      {hint ? <span className="dm-hint">{hint}</span> : null}
      {options.map((option) => (
        <label className="dm-radioRow" key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled || option.disabled === true}
            onChange={() => { onChange(option.value); }}
          />
          <span className="dm-radioText">
            <span className="dm-radioLabel">{option.label}</span>
            {option.hint ? <span className="dm-radioHint">{option.hint}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * @param {{checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean, children?: React.ReactNode}} props
 */
export function CheckRow({ checked, onChange, disabled = false, children }) {
  return (
    <label className="dm-checkRow">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => { onChange(event.target.checked); }}
      />
      <span>{children}</span>
    </label>
  );
}

/**
 * @param {{saved: boolean, saving: boolean, savedText: string, savingText: string}} props
 */
export function SavedStatus({ saved, saving, savedText, savingText }) {
  if (saving) return <span className="dm-hint" role="status">{savingText}</span>;
  if (saved) return <span className="dm-success" role="status">{savedText}</span>;
  return null;
}
