import { List } from 'lucide-react';
import './FileListButton.css';

/** 左上の、文章の一覧（ファイルオーバーレイ）を開くボタン。ショートカットを知らなくても開けるように置いている */
export default function FileListButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="file-list-btn"
      // 押しても本文からフォーカスを取らない（Cmd+O で開いたときと同じにする）
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label="文章の一覧を開く"
      title="文章の一覧を開く（Cmd+O）"
    >
      <List size={20} strokeWidth={1.5} />
    </button>
  );
}
