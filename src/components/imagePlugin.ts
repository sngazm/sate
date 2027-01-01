/**
 * 本文の画像（spec/images.md）
 *
 * Milkdown の画像は段落の中の 1 文字ぶんの要素（inline）なので、Sate では画像だけの段落として入れる。
 * - 表示: 真ん中に、本文の幅と画面の高さの 4 割に収まる大きさで出す（App.css の .sate-image）
 * - 貼り付け: 画像か画像ファイルなら保存して挿入する
 * - キャレット: 画像だけの段落の中には置かない。矢印キーでは飛び越え、クリックでは画像を選ぶ
 * - 画像を選んで文字を打っても、画像は消さずに次の段落へ書く。Backspace / Delete で消す
 */
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@milkdown/prose/state';
import type { EditorState, Transaction } from '@milkdown/prose/state';
import { Fragment, Slice } from '@milkdown/prose/model';
import type { Node, ResolvedPos } from '@milkdown/prose/model';
import type { EditorView, NodeView } from '@milkdown/prose/view';
import { closeHistory } from '@milkdown/prose/history';
import { imageSchema } from '@milkdown/preset-commonmark';
import { $prose, $view } from '@milkdown/utils';
import { loadImage, localPath, takeJustInserted, type ImageSource, type LoadedImage } from '../lib/images';

/** 画像だけの段落か */
function isImageParagraph(node: Node | null | undefined): boolean {
  if (node?.type.name !== 'paragraph' || node.childCount === 0) return false;
  let onlyImages = true;
  node.forEach((child) => {
    if (child.type.name !== 'image') onlyImages = false;
  });
  return onlyImages;
}

export function isImageSelected(selection: Selection): selection is NodeSelection {
  return selection instanceof NodeSelection && selection.node.type.name === 'image';
}

// ---- 表示 ----

class ImageView implements NodeView {
  dom: HTMLElement;
  private img = document.createElement('img');
  private src: string;
  private url: string | null = null;
  private destroyed = false;
  private view: EditorView;

  constructor(node: Node, view: EditorView, vaultDir: string) {
    this.view = view;
    this.src = node.attrs.src;
    this.dom = document.createElement('span');
    this.dom.className = 'sate-image';
    this.dom.contentEditable = 'false';
    this.img.alt = node.attrs.alt ?? '';
    this.img.draggable = false;
    this.dom.append(this.img);

    const path = localPath(this.src);
    if (path === null) {
      // http: などの画像はそのまま読む
      this.img.addEventListener('load', () => this.layout(this.img.naturalWidth, this.img.naturalHeight));
      this.img.addEventListener('error', () => this.fail());
      this.img.src = this.src;
      return;
    }
    const fullPath = `${vaultDir}/${path}`;
    const ready = takeJustInserted(fullPath);
    if (ready) this.show(ready);
    else loadImage(fullPath).then((loaded) => this.show(loaded), () => this.fail());
  }

  private show({ url, width, height }: LoadedImage) {
    if (this.destroyed) {
      URL.revokeObjectURL(url);
      return;
    }
    this.url = url;
    this.img.src = url;
    this.layout(width, height);
  }

  /** 縦横比を先に決めて、画像が描かれる前から場所を取っておく */
  private layout(width: number, height: number) {
    if (this.destroyed || !width || !height) return;
    this.img.style.setProperty('--image-width', `${width}px`);
    this.img.style.setProperty('--image-ratio', String(width / height));
    this.dom.classList.add('sate-image--ready');
    // 本文の高さが変わったので、サイドメモの位置を合わせ直す（プラグインの view.update を呼ばせる）
    queueMicrotask(() => {
      if (!this.destroyed && !this.view.isDestroyed) this.view.dispatch(this.view.state.tr);
    });
  }

  private fail() {
    if (this.destroyed) return;
    this.img.remove();
    this.dom.classList.add('sate-image--missing');
    this.dom.textContent = `画像が見つかりません（${this.src}）`;
  }

  update(node: Node): boolean {
    return node.type.name === 'image' && node.attrs.src === this.src;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.destroyed = true;
    if (this.url) URL.revokeObjectURL(this.url);
  }
}

export const createImageView = (vaultDir: string) =>
  $view(imageSchema.node, () => (node, view) => new ImageView(node, view, vaultDir));

// ---- 挿入 ----

/** キャレットの所に画像を入れる。段落の途中なら段落を分け、キャレットは画像の次の段落に置く */
export function insertImages(view: EditorView, srcs: string[]) {
  const { schema } = view.state;
  const { paragraph, image, hardbreak } = schema.nodes;
  const blocks = srcs.map((src) => paragraph.create(null, image.create({ src })));
  const size = blocks.reduce((sum, b) => sum + b.nodeSize, 0);

  const tr = closeHistory(view.state.tr);
  if (isImageSelected(tr.selection)) {
    // 選んでいる画像は置き換えず、その次に入れる
    tr.setSelection(Selection.near(tr.doc.resolve(tr.selection.to), 1));
  } else if (!tr.selection.empty) {
    tr.deleteSelection();
  }

  const { $from } = tr.selection;
  let at: number; // 画像を入れる段落の境目
  if ($from.depth === 1 && $from.parent.type === paragraph && !isImageParagraph($from.parent)) {
    let pos = $from.pos;
    // 分けた所の強制改行は、段落の区切りになるので取り除く
    if ($from.nodeAfter?.type === hardbreak) tr.delete(pos, pos + 1);
    if ($from.nodeBefore?.type === hardbreak) {
      tr.delete(pos - 1, pos);
      pos -= 1;
    }
    const $pos = tr.doc.resolve(pos);
    if ($pos.parentOffset > 0) {
      tr.split(pos);
      at = pos + 1;
    } else {
      at = $pos.before();
    }
    tr.insert(at, blocks);
  } else {
    // リスト・見出し・引用などの中では、そのかたまりの次に入れる
    at = $from.depth > 0 ? $from.after(1) : $from.pos;
    tr.insert(at, [...blocks, paragraph.create()]);
  }
  tr.setSelection(TextSelection.create(tr.doc, at + size + 1));
  view.dispatch(tr.scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
}

const IMAGE_FILE = /\.(jpe?g|png|gif|webp|hei[cf]|avif|tiff?|bmp)$/i;

/** 貼り付けたものが画像なら取り出す。文章として貼れるもの（表計算のセルなど、画像も一緒に付いてくる）は文章として貼る */
function imagesInClipboard(data: DataTransfer | null): ImageSource[] {
  if (!data) return [];
  const files = Array.from(data.files).filter(
    (f) => (f.type.startsWith('image/') && f.type !== 'image/svg+xml') || IMAGE_FILE.test(f.name),
  );
  if (files.length === 0) return [];
  if (data.getData('text/plain').trim() && data.getData('text/html')) return [];
  return files.map((file) => ({ data: file }));
}

/** ほかのアプリの文章に付いてきた、後から読めなくなる画像（blob: など）や巨大なリンクになる画像（data:）を落とす */
function dropUnusableImages(fragment: Fragment): Fragment {
  const nodes: Node[] = [];
  fragment.forEach((node) => {
    if (node.type.name === 'image' && /^(blob|data|file|webkit-fake-url):/i.test(node.attrs.src)) return;
    nodes.push(node.isLeaf ? node : node.copy(dropUnusableImages(node.content)));
  });
  return Fragment.from(nodes);
}

// ---- キャレット ----

/** 画像の段落から上下左右キーで出たときの、飛び先の文字の位置。無ければ null */
function textBeyond(doc: Node, $inImage: ResolvedPos, dir: -1 | 1): Selection | null {
  let $pos = $inImage;
  for (;;) {
    const next = Selection.findFrom(doc.resolve(dir < 0 ? $pos.before() : $pos.after()), dir, true);
    if (!next) return null;
    const $next = dir < 0 ? next.$to : next.$from;
    if (!isImageParagraph($next.parent)) return next;
    $pos = $next;
  }
}

/** 画像の段落の前か後ろに空の段落を作ってキャレットを置く */
function openParagraph(tr: Transaction, $inImage: ResolvedPos, side: -1 | 1): Transaction {
  const at = side < 0 ? $inImage.before() : $inImage.after();
  tr.insert(at, tr.doc.type.schema.nodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, at + 1));
}

/** これから文字が入る所が画像の段落なら、文字を入れる段落を用意する */
function leaveImage(view: EditorView): boolean {
  const { selection, tr } = view.state;
  const { $from } = selection;
  if (!isImageParagraph($from.parent) || (!selection.empty && !isImageSelected(selection))) return false;
  const side = selection.empty && $from.parentOffset === 0 ? -1 : 1;
  view.dispatch(openParagraph(tr, $from, side).scrollIntoView());
  return true;
}

function selectImage(state: EditorState, pos: number): Transaction {
  return state.tr.setSelection(NodeSelection.create(state.doc, pos));
}

/** 段落の頭の Backspace と末尾の Delete。隣が画像の段落なら、くっつけずに画像を選ぶ（もう一度押すと消える） */
function selectNeighborImage(state: EditorState, dir: -1 | 1): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.depth === 0) return null;
  if ($from.parentOffset !== (dir < 0 ? 0 : $from.parent.content.size)) return null;
  const boundary = dir < 0 ? $from.before() : $from.after();
  const $boundary = state.doc.resolve(boundary);
  const neighbor = dir < 0 ? $boundary.nodeBefore : $boundary.nodeAfter;
  if (!isImageParagraph(neighbor)) return null;
  return selectImage(state, dir < 0 ? boundary - 2 : boundary + 1);
}

/** 選んでいる画像を消す。画像だけの段落なら段落ごと消し、空行を残さない */
function deleteSelectedImage(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!isImageSelected(selection)) return null;
  const { $from } = selection;
  const tr = closeHistory(state.tr);
  if ($from.parent.childCount > 1 || $from.node(-1).childCount === 1) return tr.deleteSelection();
  const at = $from.before();
  tr.delete(at, $from.after());
  return tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
}

const KEY_WINDOW_MS = 150;
const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

let jumpedAt = 0;
/** 矢印キーで画像を飛び越えた直後か。WebKit が動かした先から更に動くので、スクロールは自分でする（Editor.tsx） */
export function justJumpedOverImage(): boolean {
  return Date.now() - jumpedAt < KEY_WINDOW_MS;
}

/** @param onPaste 貼り付けた画像を保存して挿入する */
export const createImagePlugin = (onPaste: (images: ImageSource[]) => void) =>
  $prose(() => {
    let keyAt = 0;
    return new Plugin({
      key: new PluginKey('sate-image'),
      props: {
        handleDOMEvents: {
          // 変換を始める前に、画像の段落から出ておく
          compositionstart(view) {
            leaveImage(view);
            return false;
          },
        },
        handleKeyDown(view, event) {
          keyAt = Date.now();
          if (event.isComposing || event.keyCode === 229) return false;
          const { state } = view;
          let tr: Transaction | null = null;
          if (event.key === 'Backspace' || event.key === 'Delete') {
            const dir = event.key === 'Backspace' ? -1 : 1;
            tr = deleteSelectedImage(state) ?? selectNeighborImage(state, dir);
          } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
            return leaveImage(view);
          } else if (isImageSelected(state.selection) && ARROWS.includes(event.key) && !event.shiftKey) {
            const dir = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
            const target = textBeyond(state.doc, state.selection.$from, dir);
            if (target) tr = state.tr.setSelection(target);
            else if (dir > 0) tr = openParagraph(state.tr, state.selection.$from, 1);
            jumpedAt = Date.now();
            if (!tr) return true;
          }
          if (!tr) return false;
          view.dispatch(tr.scrollIntoView());
          return true;
        },
        handleTextInput(view, _from, _to, text) {
          if (!leaveImage(view)) return false;
          view.dispatch(view.state.tr.insertText(text).scrollIntoView());
          return true;
        },
        handlePaste(view, event) {
          const images = imagesInClipboard(event.clipboardData);
          if (images.length > 0) {
            onPaste(images);
            return true;
          }
          // 文章を貼るときも、選んでいる画像を消さない
          leaveImage(view);
          return false;
        },
        transformPasted: (slice) => new Slice(dropUnusableImages(slice.content), slice.openStart, slice.openEnd),
      },
      appendTransaction(trs, oldState, state) {
        const { selection } = state;
        if (!(selection instanceof TextSelection) || !selection.empty) return null;
        if (!trs.some((tr) => tr.selectionSet) || trs.some((tr) => tr.docChanged)) return null;
        const { $from } = selection;
        if (!isImageParagraph($from.parent)) return null;

        // クリックしたら画像を選ぶ
        if (trs.some((tr) => tr.getMeta('pointer'))) {
          return selectImage(state, $from.nodeAfter ? $from.pos : $from.pos - 1);
        }
        if (Date.now() - keyAt < KEY_WINDOW_MS) {
          const dir = selection.head >= oldState.selection.head ? 1 : -1;
          jumpedAt = Date.now();
          const target = textBeyond(state.doc, $from, dir);
          if (target) return state.tr.setSelection(target).scrollIntoView();
          if (dir > 0) return openParagraph(state.tr, $from, 1).scrollIntoView();
          return selectImage(state, $from.start());
        }
        // 本文の上や下の余白をクリックした（App.tsx）。画像で始まる・終わる文章でも、その外に書けるようにする
        return openParagraph(state.tr, $from, $from.parentOffset === 0 ? -1 : 1).scrollIntoView();
      },
    });
  });
