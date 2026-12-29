import { useEffect, useRef, useState } from 'react';

// A password box with an eye button, so a typo can be checked on a phone keyboard. Takes <input> props; `type` is ours.
export default function PasswordInput(props) {
  const [shown, setShown] = useState(false);
  const inputRef = useRef(null);

  // Hide again on submit, so the browser never sends or remembers it as ordinary text.
  // The type is set on the node too: React's re-render can come after the browser has looked at the form.
  useEffect(() => {
    const input = inputRef.current;
    const form = input.form;
    if (!form) return undefined;
    const hide = () => { input.type = 'password'; setShown(false); };
    form.addEventListener('submit', hide);
    return () => form.removeEventListener('submit', hide);
  }, []);

  const label = shown ? 'Hide password' : 'Show password';

  return (
    <div className="pw-field">
      <input {...props} ref={inputRef} type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      {/* preventDefault on mousedown keeps focus in the input, so the phone keyboard stays open */}
      <button type="button" className="pw-eye" aria-label={label} title={label} aria-controls={props.id}
        onMouseDown={(e) => e.preventDefault()} onClick={() => setShown((s) => !s)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <path d="M3 3l18 18" />}
        </svg>
      </button>
    </div>
  );
}
