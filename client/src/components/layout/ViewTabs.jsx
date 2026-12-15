import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import './ViewTabs.css';

/**
 * Two or more pages that do the same job, shown under one dashboard tab with a switcher on top
 * (e.g. Calendar + New post). The open view is ?view=<id>, so links and the back button work;
 * the first view is the default and has no parameter.
 *
 * @param {{ label: string, views: { id: string, label: string, icon?: any, element: JSX.Element }[] }} props
 */
export default function ViewTabs({ label, views }) {
    const [params, setParams] = useSearchParams();
    const active = views.find((v) => v.id === params.get('view')) || views[0];

    const open = (id) => {
        const next = new URLSearchParams(params);
        if (id === views[0].id) next.delete('view');
        else next.set('view', id);
        setParams(next);
    };

    return (
        <>
            <div className="view-tabs segmented" role="tablist" aria-label={label}>
                {views.map((v) => (
                    <button key={v.id} type="button" role="tab" aria-selected={active.id === v.id} className={active.id === v.id ? 'is-active' : ''} onClick={() => open(v.id)}>
                        {v.icon ? <v.icon size={15} /> : null} {v.label}
                    </button>
                ))}
            </div>
            <div key={active.id}>{active.element}</div>
        </>
    );
}

/** An old dashboard address that now lives under another tab: keeps its own query (?project=…). */
export function RedirectToView({ to, param = 'view', value }) {
    const { search } = useLocation();
    const next = new URLSearchParams(search);
    next.set(param, value);
    return <Navigate to={`${to}?${next.toString()}`} replace />;
}
