import { create } from 'zustand';
import { aiEditApi, applyEditPlan, DEFAULT_EDIT_OPTIONS, DEFAULT_VLOG_FINISH, waitForJob, type EditOptions, type EditPlan, type LearnTarget, type StyleProfile, type VlogFinish } from '../lib/ai-edit';

/** A reference waiting to be learned: a link or a file. */
export type PendingReference = { url?: string; file?: File };
import { useMediaStore } from './media-store';

type Task = { stage: string; progress: number; error: string | null; running: boolean; code?: string };
const IDLE: Task = { stage: '', progress: 0, error: null, running: false };

interface AiEditState {
    open: boolean;
    presets: StyleProfile[];
    styles: StyleProfile[];
    loaded: boolean;
    loadError: string | null;
    selectedId: string | null;
    footageId: string | null;
    /** Vlog: more clips after footageId, in order; edited one by one and joined into one edit. */
    extraFootageIds: string[];
    /** Vlog: transitions between clips and a music bed, applied with the plan. */
    finish: VlogFinish;
    options: EditOptions;
    analysis: Task;
    edit: Task;
    plan: EditPlan | null;
    planMediaId: string | null;
    /** The footage a vlog plan was made from, in order (planMediaId is the first). */
    planMediaIds: string[];
    controllers: { analysis: AbortController | null; edit: AbortController | null };

    openStudio: () => void;
    close: () => void;
    load: () => Promise<void>;
    select: (id: string) => void;
    setFootage: (id: string | null) => void;
    setExtraFootage: (ids: string[]) => void;
    setFinish: (partial: Partial<VlogFinish>) => void;
    setOptions: (partial: Partial<EditOptions>) => void;
    analyze: (input: { url?: string; file?: File }) => Promise<void>;
    /** Template the builder adds references to (null: a new template). */
    builderTarget: string | null;
    setBuilderTarget: (id: string | null) => void;
    /** Learns each reference in turn into one template (new with `name`, or `templateId`). Returns failures. */
    learn: (input: { name?: string; templateId?: string; references: PendingReference[] }) => Promise<{ failed: { label: string; error: string }[]; templateId: string | null }>;
    newVersion: (id: string, name?: string) => Promise<void>;
    removeReference: (id: string, refId: string) => Promise<void>;
    cancelAnalysis: () => void;
    removeStyle: (id: string) => Promise<void>;
    updateStyle: (id: string, patch: Partial<StyleProfile>) => Promise<void>;
    runEdit: () => Promise<void>;
    cancelEdit: () => void;
    apply: () => Promise<string[]>;
    reset: () => void;
}

export const useAiEditStore = create<AiEditState>((set, get) => ({
    open: false,
    presets: [],
    styles: [],
    loaded: false,
    loadError: null,
    selectedId: null,
    footageId: null,
    extraFootageIds: [],
    finish: DEFAULT_VLOG_FINISH,
    options: DEFAULT_EDIT_OPTIONS,
    analysis: IDLE,
    builderTarget: null,
    edit: IDLE,
    plan: null,
    planMediaId: null,
    planMediaIds: [],
    controllers: { analysis: null, edit: null },

    openStudio: () => {
        set({ open: true });
        if (!get().loaded) get().load();
        // Default footage: the first video in the project.
        if (!get().footageId) {
            const video = useMediaStore.getState().items.find((i) => i.type === 'video');
            if (video) set({ footageId: video.id });
        }
    },
    close: () => set({ open: false }),

    load: async () => {
        try {
            const [presets, styles] = await Promise.all([aiEditApi.presets(), aiEditApi.styles()]);
            set((s) => ({ presets, styles, loaded: true, loadError: null, selectedId: s.selectedId || styles[0]?.id || presets[0]?.id || null }));
        } catch (error) {
            set({ loadError: (error as Error).message });
        }
    },

    select: (selectedId) => set({ selectedId }),
    setFootage: (footageId) => set((s) => ({ footageId, extraFootageIds: s.extraFootageIds.filter((id) => id !== footageId) })),
    setExtraFootage: (extraFootageIds) => set({ extraFootageIds }),
    setFinish: (partial) => set((s) => ({ finish: { ...s.finish, ...partial } })),
    setOptions: (partial) => set((s) => ({ options: { ...s.options, ...partial } })),

    analyze: async ({ url, file }) => {
        get().controllers.analysis?.abort();
        const controller = new AbortController();
        set((s) => ({ analysis: { stage: file ? 'Uploading the reference' : 'Downloading the reference', progress: 2, error: null, running: true }, controllers: { ...s.controllers, analysis: controller } }));
        try {
            const jobId = file ? await aiEditApi.analyzeFile(file) : await aiEditApi.analyzeLink(url || '');
            const job = await waitForJob(jobId, (j) => set({ analysis: { stage: j.stage, progress: j.progress, error: null, running: true } }), controller.signal);
            const styles = await aiEditApi.styles();
            set({ styles, selectedId: job.styleId || styles[0]?.id || get().selectedId, analysis: IDLE });
        } catch (error) {
            const message = (error as Error).message;
            set({ analysis: message === 'Cancelled' ? IDLE : { ...IDLE, error: message, code: (error as Error & { code?: string }).code } });
        }
    },
    setBuilderTarget: (builderTarget) => set({ builderTarget }),

    learn: async ({ name, templateId, references }) => {
        get().controllers.analysis?.abort();
        const controller = new AbortController();
        set((s) => ({ controllers: { ...s.controllers, analysis: controller } }));
        let target: string | null = templateId || null;
        const failed: { label: string; error: string }[] = [];
        const total = references.length;
        for (const [i, ref] of references.entries()) {
            if (controller.signal.aborted) break;
            const label = ref.file ? ref.file.name : ref.url || 'reference';
            const prefix = total > 1 ? `Reference ${i + 1} of ${total}: ` : '';
            const progress = (p: number) => Math.round(((i + p / 100) / total) * 100);
            set({ analysis: { stage: `${prefix}${ref.file ? 'Uploading' : 'Downloading'}`, progress: progress(2), error: null, running: true } });
            try {
                // The first reference that succeeds creates the template; the rest are added to it.
                const into: LearnTarget = target ? { templateId: target } : { name };
                const jobId = ref.file ? await aiEditApi.analyzeFile(ref.file, into) : await aiEditApi.analyzeLink(ref.url || '', into);
                const job = await waitForJob(jobId, (j) => set({ analysis: { stage: `${prefix}${j.stage}`, progress: progress(j.progress), error: null, running: true } }), controller.signal);
                target = job.styleId || target;
            } catch (error) {
                const message = (error as Error).message;
                if (message === 'Cancelled') break;
                failed.push({ label, error: message });
            }
        }
        const styles = await aiEditApi.styles().catch(() => get().styles);
        const summary = failed.length ? `${total - failed.length} of ${total} learned. ${failed.map((f) => `${f.label}: ${f.error}`).join(' ')}` : null;
        set({ styles, selectedId: target || get().selectedId, builderTarget: null, analysis: summary ? { ...IDLE, error: summary } : IDLE });
        return { failed, templateId: target };
    },

    newVersion: async (id, name) => {
        const style = await aiEditApi.newVersion(id, name);
        set((s) => ({ styles: [style, ...s.styles], selectedId: style.id }));
    },

    removeReference: async (id, refId) => {
        const style = await aiEditApi.removeReference(id, refId);
        set((s) => ({ styles: s.styles.map((st) => (st.id === id ? style : st)) }));
    },

    cancelAnalysis: () => {
        get().controllers.analysis?.abort();
        set({ analysis: IDLE });
    },

    removeStyle: async (id) => {
        await aiEditApi.deleteStyle(id);
        set((s) => {
            const styles = s.styles.filter((st) => st.id !== id);
            return { styles, selectedId: s.selectedId === id ? styles[0]?.id || s.presets[0]?.id || null : s.selectedId };
        });
    },

    updateStyle: async (id, patch) => {
        const style = await aiEditApi.updateStyle(id, patch);
        set((s) => ({ styles: s.styles.map((st) => (st.id === id ? style : st)) }));
    },

    runEdit: async () => {
        const { footageId, extraFootageIds, selectedId, options, presets } = get();
        const clipIds = footageId ? [footageId, ...extraFootageIds.filter((id) => id !== footageId)] : [];
        if (!footageId) throw new Error('Choose the footage to edit.');
        if (!selectedId) throw new Error('Choose a style.');
        get().controllers.edit?.abort();
        const controller = new AbortController();
        set((s) => ({ edit: { stage: 'Uploading your footage', progress: 1, error: null, running: true }, plan: null, controllers: { ...s.controllers, edit: controller } }));
        try {
            const uploads = await useMediaStore.getState().ensureUploaded(clipIds, (done, total) =>
                set({ edit: { stage: `Uploading your footage`, progress: Math.round((done / Math.max(1, total)) * 5), error: null, running: true } })
            );
            const isPreset = presets.some((p) => p.id === selectedId);
            const jobId = await aiEditApi.startEdit({
                ...(clipIds.length > 1 ? { sourceUploadIds: clipIds.map((id) => uploads[id]) } : { sourceUploadId: uploads[footageId] }),
                ...(isPreset ? { presetId: selectedId } : { styleId: selectedId }),
                options,
            });
            const job = await waitForJob(jobId, (j) => set({ edit: { stage: j.stage, progress: Math.max(5, j.progress), error: null, running: true } }), controller.signal);
            set({ plan: job.plan || null, planMediaId: footageId, planMediaIds: clipIds, edit: IDLE });
        } catch (error) {
            const message = (error as Error).message;
            set({ edit: message === 'Cancelled' ? IDLE : { ...IDLE, error: message } });
        }
    },
    cancelEdit: () => {
        get().controllers.edit?.abort();
        set({ edit: IDLE });
    },

    apply: async () => {
        const { plan, planMediaId, planMediaIds, finish } = get();
        if (!plan || !planMediaId) return [];
        return applyEditPlan(plan, planMediaIds.length ? planMediaIds : planMediaId, finish);
    },

    reset: () => set({ plan: null, planMediaId: null, planMediaIds: [], edit: IDLE }),
}));
