import { isApple } from '../../device/install';
import { Icon, type IconName } from '../../ui/kit';

/** How to put Split on the home screen, where the browser has no button for it. */
export function InstallSteps({ apple = isApple() }: { apple?: boolean }) {
  const steps: [IconName, string][] = apple
    ? [['globe', 'Open this page in Safari'], ['share', 'Tap the Share button. It is a square with an arrow'], ['plus', 'Choose “Add to Home Screen”, then Add']]
    : [['globe', 'Open this page in Chrome'], ['more', 'Open the browser menu, at the top right'], ['download', 'Choose “Install app” or “Add to Home screen”']];
  return <ol className="stack" style={{ margin: 0, padding: 0, listStyle: 'none' }}>{steps.map(([icon, text], i) => <li key={text} className="row"><span className="lead"><Icon n={icon} /></span><span className="bm grow">{i + 1}. {text}</span></li>)}</ol>;
}
