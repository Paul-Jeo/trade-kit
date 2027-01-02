import {
  LinearChevronDownIcon,
  LinearChevronRightIcon,
  LinearCloseIcon,
  LinearDockLeftIcon,
  ProspectingViewIcon,
} from './ProspectingIcons';
import {
  PROSPECTING_NAV_GROUPS,
  PROSPECTING_VIEW_LABELS,
  type ProspectingViewId,
} from './prospecting-b1-state';

export function ProspectingSidebar({
  activeView,
  badges,
  foldedGroups,
  popped,
  onSelectView,
  onToggleGroup,
  onClose,
}: {
  activeView: ProspectingViewId;
  badges: Partial<Record<ProspectingViewId, number>>;
  foldedGroups: readonly string[];
  popped: boolean;
  onSelectView: (view: ProspectingViewId) => void;
  onToggleGroup: (groupId: string) => void;
  onClose: () => void;
}) {
  return (
    <nav
      aria-label="获客二级菜单"
      className={`p-branch${popped ? ' is-popped' : ''}`}
      data-prospecting-sidebar="true"
    >
      <div className="p-branch-top">
        <b>主动获客</b>
        <button
          type="button"
          className="p-ico"
          title={popped ? '关闭菜单' : '收起二级菜单'}
          aria-label={popped ? '关闭菜单' : '收起二级菜单'}
          onClick={onClose}
        >
          {popped ? <LinearCloseIcon size={15}/> : <LinearDockLeftIcon size={15}/>}
        </button>
      </div>
      <div className="p-branch-list">
        {PROSPECTING_NAV_GROUPS.map((group, idx) => {
          const folded = foldedGroups.includes(group.id);
          return (
            <div key={group.id} className="p-ngroup" data-nav-group={group.id}>
              {idx > 0 && (
                <button
                  type="button"
                  className="p-nlabel"
                  aria-expanded={!folded}
                  onClick={() => onToggleGroup(group.id)}
                >
                  <span>{group.title}</span>
                  {folded ? <LinearChevronRightIcon size={12}/> : <LinearChevronDownIcon size={12}/>}
                </button>
              )}
              {!folded && group.items.map(viewId => {
                const count = badges[viewId] ?? 0;
                const active = activeView === viewId;
                return (
                  <button
                    key={viewId}
                    type="button"
                    className="p-nentry"
                    aria-current={active ? 'page' : undefined}
                    data-nav-view={viewId}
                    onClick={() => onSelectView(viewId)}
                  >
                    <ProspectingViewIcon view={viewId} size={15}/>
                    <span>{PROSPECTING_VIEW_LABELS[viewId]}</span>
                    {count > 0 && <small className="p-tabular">{count}</small>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
