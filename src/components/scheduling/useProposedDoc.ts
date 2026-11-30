'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, isNotFound, schedFetch } from '@/lib/roster-api';

/**
 * Load and save a settings document from an endpoint the backend may not have yet.
 * A 404 on load sets `unavailable` and falls back to `fallback`, so the screen can still
 * show the form (read-only) and say saving isn't possible.
 */
export function useProposedDoc<T>({ path, query, key, normalize, fallback }: {
    path: string;
    query?: Record<string, string>;
    key: string;
    normalize: (raw: unknown) => T;
    fallback: T;
}) {
    const [saved, setSaved] = useState<T | null>(null);
    const [draft, setDraft] = useState<T | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [unavailable, setUnavailable] = useState(false);
    const ref = useRef({ normalize, query, fallback });
    useEffect(() => { ref.current = { normalize, query, fallback }; }, [normalize, query, fallback]);

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const doc = ref.current.normalize(await schedFetch<unknown>(path, { query: ref.current.query }));
            setUnavailable(false);
            setSaved(doc);
            setDraft(doc);
        } catch (err) {
            if (isNotFound(err)) {
                setUnavailable(true);
                setSaved(ref.current.fallback);
                setDraft(ref.current.fallback);
            } else {
                setError(errorText(err));
            }
        } finally {
            setLoading(false);
        }
    }, [path]);

    useEffect(() => { void load(); }, [load, key]);

    const save = useCallback(async (body: unknown) => {
        setSaving(true);
        try {
            const reply = await schedFetch<unknown>(path, { method: 'PUT', query: ref.current.query, body });
            const doc = reply ? ref.current.normalize(reply) : (draft as T);
            setSaved(doc);
            setDraft(doc);
        } finally {
            setSaving(false);
        }
    }, [path, draft]);

    return { saved, draft, setDraft, loading, saving, error, unavailable, reload: load, save, discard: () => setDraft(saved) };
}
