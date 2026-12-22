import { Minus, Plus, X } from 'lucide-react';
import type {
  ReaderFont,
  ReaderLayout,
  ReaderSettings,
  ReaderTheme,
} from '../../shared/contracts';

export interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  effectiveLayout?: 'scroll' | 'paged-single' | 'paged-double';
  onChange: (next: ReaderSettings) => void;
  onClose: () => void;
}

const THEMES: { value: ReaderTheme; label: string; color: string }[] = [
  { value: 'paper', label: '羊皮纸', color: '#F6F1E7' },
  { value: 'white', label: '纯白', color: '#FFFFFF' },
  { value: 'sage', label: '护眼', color: '#E3EDCD' },
  { value: 'night', label: '夜间', color: '#181A1F' },
];

const LAYOUTS: { value: ReaderLayout; label: string }[] = [
  { value: 'paged-auto', label: '智能翻页' },
  { value: 'paged-single', label: '单栏' },
  { value: 'paged-double', label: '双栏' },
  { value: 'scroll', label: '滚动' },
];

const FONTS: { value: ReaderFont; label: string }[] = [
  { value: 'sans', label: '现代黑体' },
  { value: 'serif', label: '经典衬线' },
  { value: 'kai', label: '手写楷体' },
];

export const MIN_FONT_SIZE = 14;
export const MAX_FONT_SIZE = 28;
export const MIN_LINE_HEIGHT = 1.5;
export const MAX_LINE_HEIGHT = 2.2;
export const MIN_CONTENT_WIDTH = 680;
export const MAX_CONTENT_WIDTH = 1100;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function ReaderSettingsPanel({
  settings,
  effectiveLayout,
  onChange,
  onClose,
}: ReaderSettingsPanelProps) {
  const setFontSize = (size: number) => {
    const next = Math.round(clamp(size, MIN_FONT_SIZE, MAX_FONT_SIZE));
    if (next !== settings.fontSize) onChange({ ...settings, fontSize: next });
  };

  const setLineHeight = (value: number) => {
    const next = Math.round(clamp(value, MIN_LINE_HEIGHT, MAX_LINE_HEIGHT) * 100) / 100;
    if (next !== settings.lineHeight) onChange({ ...settings, lineHeight: next });
  };

  const setContentWidth = (value: number) => {
    const next = Math.round(clamp(value, MIN_CONTENT_WIDTH, MAX_CONTENT_WIDTH));
    if (next !== settings.contentWidth) onChange({ ...settings, contentWidth: next });
  };

  return (
    <aside className="reader-settings-panel" role="dialog" aria-label="阅读设置">
      <div className="reader-settings-head">
        <span className="reader-settings-title">阅读设置</span>
        <button
          type="button"
          className="reader-settings-close"
          onClick={onClose}
          aria-label="关闭设置"
          title="关闭设置"
        >
          <X size={16} />
        </button>
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>主题</span>
        </div>
        <div className="reader-theme-row" role="radiogroup" aria-label="阅读主题">
          {THEMES.map((theme) => {
            const active = settings.theme === theme.value;
            return (
              <button
                key={theme.value}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={theme.label}
                title={theme.label}
                className={`reader-theme-swatch${active ? ' active' : ''}`}
                onClick={() => onChange({ ...settings, theme: theme.value })}
              >
                <span
                  className="reader-theme-dot"
                  style={{ backgroundColor: theme.color }}
                  aria-hidden="true"
                />
                <span>{theme.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>布局</span>
        </div>
        <div className="reader-seg" role="radiogroup" aria-label="阅读布局">
          {LAYOUTS.map((layout) => {
            const active = settings.layout === layout.value;
            return (
              <button
                key={layout.value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`reader-seg-btn${active ? ' active' : ''}`}
                onClick={() => onChange({ ...settings, layout: layout.value })}
              >
                {layout.label}
              </button>
            );
          })}
        </div>
        {settings.layout === 'paged-auto' && (
          <p className="reader-setting-hint">
            已按当前窗口宽度自动适配：{effectiveLayout === 'paged-double' ? '双栏翻页' : '单栏翻页'}
          </p>
        )}
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>字体</span>
        </div>
        <div className="reader-seg" role="radiogroup" aria-label="正文字体">
          {FONTS.map((font) => {
            const active = settings.font === font.value;
            return (
              <button
                key={font.value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`reader-seg-btn${active ? ' active' : ''}`}
                onClick={() => onChange({ ...settings, font: font.value })}
              >
                {font.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>字号</span>
          <span className="reader-setting-value">{settings.fontSize}px</span>
        </div>
        <div className="reader-font-size-row">
          <button
            type="button"
            className="reader-step-btn"
            onClick={() => setFontSize(settings.fontSize - 1)}
            disabled={settings.fontSize <= MIN_FONT_SIZE}
            aria-label="减小字号"
            title="减小字号"
          >
            <Minus size={14} />
          </button>
          <input
            className="reader-range"
            type="range"
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            step={1}
            value={settings.fontSize}
            onChange={(event) => setFontSize(Number(event.target.value))}
            aria-label="字号"
          />
          <button
            type="button"
            className="reader-step-btn"
            onClick={() => setFontSize(settings.fontSize + 1)}
            disabled={settings.fontSize >= MAX_FONT_SIZE}
            aria-label="增大字号"
            title="增大字号"
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>行距</span>
          <span className="reader-setting-value">{settings.lineHeight.toFixed(2)}</span>
        </div>
        <input
          className="reader-range"
          type="range"
          min={MIN_LINE_HEIGHT}
          max={MAX_LINE_HEIGHT}
          step={0.05}
          value={settings.lineHeight}
          onChange={(event) => setLineHeight(Number(event.target.value))}
          aria-label="行距"
        />
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-label">
          <span>正文宽度</span>
          <span className="reader-setting-value">{settings.contentWidth}px</span>
        </div>
        <input
          className="reader-range"
          type="range"
          min={MIN_CONTENT_WIDTH}
          max={MAX_CONTENT_WIDTH}
          step={20}
          value={settings.contentWidth}
          onChange={(event) => setContentWidth(Number(event.target.value))}
          aria-label="正文宽度"
        />
        <p className={`reader-setting-hint${settings.layout === 'scroll' ? '' : ' disabled'}`}>
          {settings.layout === 'scroll' ? '滚动阅读模式下生效' : '切换至滚动阅读模式后生效'}
        </p>
      </div>

      <div className="reader-setting-group">
        <div className="reader-setting-toggle-row">
          <div>
            <div className="reader-setting-toggle-title">首行缩进</div>
            <div className="reader-setting-hint" style={{ marginTop: 2 }}>
              中文段落首行自动缩进两字符
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.textIndent !== false}
            aria-label="首行缩进"
            className={`reader-switch${settings.textIndent !== false ? ' is-on' : ''}`}
            onClick={() =>
              onChange({
                ...settings,
                textIndent: settings.textIndent === false,
              })
            }
          >
            <span className="reader-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}

export default ReaderSettingsPanel;
