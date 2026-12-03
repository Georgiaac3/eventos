"use client";

import { useRef, useState } from "react";
import { RESUME_EXTENSIONS, RESUME_MAX_BYTES, type Resume, type ResumeProfile, type ResumeReadResult, api, uploadResume } from "@/lib/api";

const ACCEPT = [...RESUME_EXTENSIONS, "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].join(",");

function fmtSize(n: number) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

const ext = (name: string) => name.slice(name.lastIndexOf(".")).toLowerCase();

/**
 * Resume picker for onboarding and settings. Uploads as soon as a file is chosen (independent of the form's Save);
 * the server reads it once and the background it took is shown below, where the user can correct it.
 */
export function ResumeUpload({ initial, initialProfile }: { initial: Resume | null; initialProfile: ResumeProfile | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [resume, setResume] = useState<Resume | null>(initial);
  const [profile, setProfile] = useState<ResumeProfile | null>(initialProfile);
  const [readErr, setReadErr] = useState<string | null>(null); // the file is saved but couldn't be read
  const [busy, setBusy] = useState<string | null>(null); // "Uploading and reading x.pdf…" / "Removing…"
  const [over, setOver] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function took(r: ResumeReadResult) {
    setProfile(r.profile);
    setReadErr(r.profileError);
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setErr(null);
    if (ext(file.name) === ".doc") return setErr("Older .doc files can't be read. Save it as a PDF and upload that.");
    if (!RESUME_EXTENSIONS.includes(ext(file.name))) return setErr("Upload a PDF or Word (.docx) file.");
    if (file.size > RESUME_MAX_BYTES) return setErr("That file is over 4 MB. Try exporting a smaller PDF.");
    setBusy(`Uploading and reading ${file.name}…`);
    try {
      const r = await uploadResume(file);
      setResume({ filename: r.filename, size: r.size, uploadedAt: r.uploadedAt });
      took(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = ""; // so picking the same file again still fires onChange
    }
  }

  async function analyze() {
    setErr(null);
    setBusy("Reading your resume…");
    try {
      took(await api<ResumeReadResult>("resume/analyze", {}));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setErr(null);
    setBusy("Removing…");
    try {
      await api("resume/delete", {});
      setResume(null);
      setProfile(null);
      setReadErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const pick = () => input.current?.click();

  return (
    <div className="resume">
      <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => upload(e.target.files?.[0])} />

      {resume ? (
        <div className="file-card">
          <span className="file-badge">{ext(resume.filename).slice(1).toUpperCase()}</span>
          <div className="file-info">
            <div className="file-name" title={resume.filename}>{resume.filename}</div>
            <div className="small muted" aria-live="polite">{busy ?? `${fmtSize(resume.size)} · Uploaded ${fmtDate(resume.uploadedAt)}`}</div>
          </div>
          <div className="file-actions">
            <button type="button" className="link" onClick={pick} disabled={!!busy}>Replace</button>
            <button type="button" className="link" onClick={remove} disabled={!!busy}>Remove</button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className={`dropzone ${over ? "over" : ""}`}
          onClick={pick}
          disabled={!!busy}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files[0]); }}
        >
          {busy ?? <><span><strong>Drop your resume here</strong> or browse</span><span className="small">PDF or Word (.docx) · up to 4 MB</span></>}
        </button>
      )}

      {err && <p className="err" role="alert" style={{ margin: "8px 0 0" }}>{err}</p>}
      {resume && !busy && readErr && (
        <p className="err" role="alert" style={{ margin: "8px 0 0" }}>
          {readErr} <button type="button" className="link" onClick={analyze}>Try again</button>
        </p>
      )}
      {resume && !busy && !readErr && !profile && (
        <p className="small muted" style={{ margin: "8px 0 0" }}>
          Your agent hasn&apos;t read this resume yet. <button type="button" className="link" onClick={analyze}>Read it now</button>
        </p>
      )}
      {resume && profile && <ResumeProfileCard profile={profile} onSaved={setProfile} disabled={!!busy} />}
    </div>
  );
}

/** What the agent took from the resume; the summary and matching keywords can be corrected. */
function ResumeProfileCard({ profile, onSaved, disabled }: { profile: ResumeProfile; onSaved: (p: ResumeProfile) => void; disabled: boolean }) {
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(profile.summary);
  const [keywords, setKeywords] = useState<string[]>(profile.keywords);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function startEdit() {
    setSummary(profile.summary);
    setKeywords(profile.keywords);
    setDraft("");
    setErr(null);
    setEditing(true);
  }

  function addKeyword() {
    const k = draft.trim().toLowerCase();
    if (k && !keywords.includes(k)) setKeywords([...keywords, k]);
    setDraft("");
  }

  async function save() {
    setSaving(true);
    setErr(null);
    try {
      const all = draft.trim() && !keywords.includes(draft.trim().toLowerCase()) ? [...keywords, draft.trim().toLowerCase()] : keywords;
      const r = await api<{ profile: ResumeProfile }>("resume/profile", { summary, keywords: all });
      onSaved(r.profile);
      setEditing(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const rows: [string, string[]][] = [
    ["Industries", profile.industries], ["Roles", profile.roles], ["Skills", profile.skills], ["Likely goals", profile.goals],
  ];

  return (
    <div className="resume-profile">
      <div className="resume-profile-head">
        <span>What your agent took from it</span>
        {!editing && <button type="button" className="link" onClick={startEdit} disabled={disabled}>Edit</button>}
      </div>

      {editing ? (
        <>
          <textarea className="input" rows={2} maxLength={400} value={summary} onChange={(e) => setSummary(e.target.value)} aria-label="Background summary" />
          <p className="small muted" style={{ margin: "12px 0 6px" }}>Used to match events (remove any that are off, add your own):</p>
          <div className="chips">
            {keywords.map((k) => (
              <span key={k} className="chip sm on">
                {k}
                <button type="button" className="chip-x" aria-label={`Remove ${k}`} onClick={() => setKeywords(keywords.filter((x) => x !== k))}>×</button>
              </span>
            ))}
            <input className="chip-input" value={draft} placeholder="Add a keyword" maxLength={60} aria-label="Add a keyword"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addKeyword(); } }} />
          </div>
          <div className="actions" style={{ marginTop: 14 }}>
            <button type="button" className="pill sm" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            <button type="button" className="text sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
            {err && <span className="err">{err}</span>}
          </div>
        </>
      ) : (
        <>
          {profile.summary && <p className="resume-summary">{profile.summary}</p>}
          <dl className="resume-facts">
            {rows.filter(([, v]) => v.length > 0).map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{v.join(" · ")}</dd></div>
            ))}
            {profile.keywords.length > 0 && <div><dt>Matches on</dt><dd>{profile.keywords.join(" · ")}</dd></div>}
          </dl>
        </>
      )}
    </div>
  );
}
