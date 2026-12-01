// 艶華 HPニュース投稿 / Scriptable
const host = "https://enka-salon.jp";
const path = "/hp/dashboard?tab=news&compose=iphone";

async function choosePhotos() {
  const fm = FileManager.iCloud();
  const folder = fm.bookmarkExists("艶華")
    ? fm.bookmarkedPath("艶華")
    : fm.joinPath(fm.documentsDirectory(), "艶華");
  if (!fm.fileExists(folder)) fm.createDirectory(folder, true);
  const names = fm.listContents(folder)
    .filter(name => /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(name))
    .sort((a, b) => a.localeCompare(b, "ja"));
  const selected = [];
  while (names.length) {
    const picker = new Alert();
    picker.title = "艶華フォルダ";
    picker.message = "投稿に使う画像を選んでください。";
    picker.addAction(selected.length ? selected.length + "枚で入力画面へ" : "画像なしで入力画面へ");
    for (const name of names) picker.addAction((selected.includes(name) ? "✓ " : "") + name);
    picker.addCancelAction("キャンセル");
    const index = await picker.presentSheet();
    if (index < 0) return null;
    if (index === 0) break;
    const name = names[index - 1];
    if (selected.includes(name)) selected.splice(selected.indexOf(name), 1);
    else selected.push(name);
  }
  const photos = [];
  for (const name of selected) {
    const file = fm.joinPath(folder, name);
    if (fm.isFileStoredIniCloud(file)) await fm.downloadFileFromiCloud(file);
    const photo = fm.readImage(file);
    const ratio = Math.min(1, 1800 / Math.max(photo.size.width, photo.size.height));
    const size = new Size(Math.max(1, Math.round(photo.size.width * ratio)), Math.max(1, Math.round(photo.size.height * ratio)));
    const canvas = new DrawContext();
    canvas.size = size;
    canvas.respectScreenScale = false;
    canvas.opaque = true;
    canvas.setFillColor(Color.white());
    canvas.fillRect(new Rect(0, 0, size.width, size.height));
    canvas.drawImageInRect(photo, new Rect(0, 0, size.width, size.height));
    photos.push({name: name.replace(/\.[^.]+$/, ".jpg"), data: Data.fromJPEG(canvas.getImage()).toBase64String()});
  }
  return photos;
}

async function compose() {
  let photos;
  try {
    photos = await choosePhotos();
  } catch {
    const alert = new Alert();
    alert.title = "フォルダの画像を読み込めませんでした";
    alert.message = "入力画面の「画像を添付」からファイルを選べます。";
    alert.addAction("入力画面へ");
    alert.addCancelAction("閉じる");
    if (await alert.presentAlert() < 0) return;
    photos = [];
  }
  if (!photos) return;
  const page = new WebView();
  const route = path + (photos.length ? "&attachments=1" : "");
  await page.loadURL(host + "/login?returnTo=" + encodeURIComponent(route));
  const shown = page.present(true);
  let closed = false;
  shown.then(() => { closed = true; }, () => { closed = true; });
  // Wait through sign-in. Only deliver files to the first-party compose form.
  const target = 'location.origin === "https://enka-salon.jp" && location.pathname === "/hp/dashboard" && document.getElementById("enka-news-files")';
  if (photos.length) {
    while (!closed) {
      let ready = false;
      try { ready = await page.evaluateJavaScript("Boolean(" + target + ")"); } catch {}
      if (ready) {
        try {
          for (let i = 0; i < photos.length; i++) {
            const photo = photos[i];
            const delivered = await page.evaluateJavaScript(`(() => {
              const input = ${target};
              if (!input) return false;
              const files = input.enkaTransfer || new DataTransfer();
              const bytes = Uint8Array.from(atob(${JSON.stringify(photo.data)}), ch => ch.charCodeAt(0));
              files.items.add(new File([bytes], ${JSON.stringify(photo.name)}, {type:"image/jpeg"}));
              input.enkaTransfer = files;
              if (${i === photos.length - 1}) {
                input.files = files.files;
                delete input.enkaTransfer;
                input.dispatchEvent(new Event("change", {bubbles:true}));
              }
              return true;
            })()`);
            if (!delivered) throw Error();
          }
        } catch {
          if (!closed) {
            const alert = new Alert();
            alert.title = "画像を添付できませんでした";
            alert.message = "入力画面の「画像を添付」から選び直してください。";
            alert.addAction("閉じる");
            await alert.presentAlert();
          }
        }
        break;
      }
      await new Promise(resolve => Timer.schedule(400, false, resolve));
    }
  }
  await shown;
}

if (config.runsInWidget) {
  const w = new ListWidget();
  w.addText("HPニュースを投稿");
  w.url = URLScheme.forRunningScript();
  Script.setWidget(w);
} else {
  await compose();
}
Script.complete();
