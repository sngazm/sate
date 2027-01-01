// 一覧をボタンから開いたときの「次からは Cmd+O で」の案内は、最初の 1 回だけ出す。
// 出したかどうかは設定（settings.json）ではなく localStorage に置く。なくしても案内がもう一度出るだけで、
// 設定を書き換えると DB の同期まで走るため。
const KEY = 'sate.openHintShown';

/** 案内をまだ出していなければ、出したことにして true を返す */
export function takeOpenHint(): boolean {
  try {
    if (localStorage.getItem(KEY)) return false;
    localStorage.setItem(KEY, '1');
    return true;
  } catch {
    return false;
  }
}
