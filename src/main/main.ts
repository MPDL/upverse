import * as path from "path";
import * as fs from 'fs';
import * as mime from 'mime-types';
import { netLog, Menu, Notification, dialog, BrowserWindow, IpcMainEvent, ipcMain, app } from "electron";
import log from 'electron-log/main';

import { DatasetInfo } from "../model/dataset-info";
import { FileInfo } from "../model/file-info";
import { Settings } from "./settings";
import { connectToRepository, getUserDatasets, getDataset } from "./controllers/user-controller";
import * as upload_controller from './controllers/upload-controller';
import { UserInfo } from "../model/user-info";

let mainWindow: BrowserWindow;
let settingsWindow: BrowserWindow;

const MAXFILES = 2000;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    title: "Research Data Uploader",
    width: 1600,
    height: 800,
    webPreferences: {
      webSecurity: true,      
      nodeIntegration: true,
      preload: path.join(__dirname, "..", "index-renderer", "preload.js")
    },
    center: true,
    maximizable: true,
    icon: path.join(__dirname, "..", "..", "..", "assets", "favicons", "favicon.png")
  });

  const indexPath = path.join(__dirname, '..', '..', 'views', 'index.html');
  mainWindow.loadFile(indexPath);

  // Uncomment for Debugging
  // mainWindow.webContents.openDevTools();

  mainWindow.on('close', function () {
    app.quit();
  })
}

function createSettingsWindow() {
  settingsWindow = new BrowserWindow({
    width: 800,
    height: 360,
    title: "Settings",
    parent: mainWindow, 
    modal: true, 
    webPreferences: {
      webSecurity: true,      
      nodeIntegration: true,
      preload: path.join(__dirname, "..", "settings-renderer", "preload.js")
    },
    center: true
    /*, frame: false*/
  })
  settingsWindow.setMenu(null);
  const settingsPath = path.join(__dirname, '..', '..', 'views', 'settings.html')
  settingsWindow.loadFile(settingsPath);

  settingsWindow.show();

  // Uncomment for Debugging
  // settingsWindow.webContents.openDevTools();
}

function createMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.getName().charAt(0).toUpperCase() + app.getName().slice(1),
      submenu: [
        {
          label: 'Settings',
          click() {
            createSettingsWindow();
          }
        },

        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: "Edit",
      submenu: [
        { label: "Cut", accelerator: "CmdOrCtrl+X", role: "cut" },
        { label: "Copy", accelerator: "CmdOrCtrl+C", role: "copy" },
        { label: "Paste", accelerator: "CmdOrCtrl+V", role: "paste" },
        { label: "Select All", accelerator: "CmdOrCtrl+A", role: "selectAll" }
      ]
    },
  ];

  const menu = Menu.buildFromTemplate(template);

  Menu.setApplicationMenu(menu);
}

function alert(message: string) {
  console.log(message);
  new Notification({ title: 'Upverse alert', body: message }).show();
  const options = {
    buttons: ['OK'],
    defaultId: 0,
    title: 'Upverse alert',
    message: message,
  };
  if (mainWindow) {
    dialog.showMessageBoxSync(mainWindow, options);
  }
}

app.on("ready", () => {
  const userData = app.getPath("userData");
  netLog.startLogging(path.join(userData, "net-log"));

  createMainWindow();
  createMenu();

  try {
    new Settings(); 
    if (!Settings.loadSettings()) {
      alert('Please, set your Settings');
      createSettingsWindow();
    } 
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    alert(errMsg);
  }

  app.on("activate", function () {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });

  mainWindow.webContents.on('did-finish-load', async () => {
    try {
      if (Settings.loadSettings()) {
        await doConnection().then( async (user: UserInfo) => {
          mainWindow.webContents.send('CONN_SUCCESS', user.getAuthor(), process.env.dv_base_uri);
        }).catch(error => {
          mainWindow.webContents.send('CONN_FAILED', error.message);
          log.error(error);
          throw error;
        });
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      alert(errMsg);
    }
  });
});

app.on("window-all-closed", () => {
  netLog.stopLogging();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

ipcMain.on('DO_TEST_CONN', async (event: IpcMainEvent, givenSettings: string[]) => {
  try {
    if (givenSettings != null && givenSettings.length == 2) {
      process.env.admin_api_key = givenSettings[0];
      process.env.dv_base_uri = givenSettings[1];

      event.reply('TEST_CONN_TRY');
      await doConnection().then( async (user: UserInfo) => {
        event.reply('TEST_CONN_SUCCESS');
        mainWindow.webContents.send('CONN_SUCCESS', user.getAuthor(), process.env.dv_base_uri);
      }).catch(error => {
        event.reply('TEST_CONN_FAILED');
        log.error(error);
        const errMsg = error instanceof Error ? error.message : String(error);
        alert(errMsg);
      });

    } else throw new Error('Please, check Settings');
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    alert(errMsg);
  }
})

ipcMain.on('DO_SAVE_SETTINGS', async(event: IpcMainEvent, givenSettings: string[]) => {
  try {
    if (givenSettings != null && givenSettings.length == 2) {
      process.env.admin_api_key = givenSettings[0];
      process.env.dv_base_uri = givenSettings[1];

      event.reply('TEST_CONN_TRY');
      await doConnection().then( async (user: UserInfo) => {
        if (Settings.save()) {
          event.reply('TEST_CONN_SUCCESS');
          alert('Settings successfully saved to disk');
          mainWindow.webContents.send('CONN_SUCCESS', user.getAuthor(), process.env.dv_base_uri);
          settingsWindow.close();
        } 
      }).catch(error => {
        event.reply('TEST_CONN_FAILED');
        Settings.loadSettings();
        log.error(error);
        const errMsg = error instanceof Error ? error.message : String(error);
        alert(errMsg);
      });

    } else throw new Error('Please, enter values');
  } catch (error) {
    alert('Upverse Settings');
  }
})

ipcMain.on('DS_SELECT_DONE', async (event: IpcMainEvent, dataset: [DatasetInfo]) => {
  if (process.env.dest_dataset !== dataset[0].global_id) {
    process.env.dest_dataset = dataset[0].global_id;
    try {
      await getDataset(dataset[0].id).then((filesCount:number) => {
        process.env.files_loaded = filesCount.toString();
     });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      alert(errMsg);
    }
  }
})

ipcMain.on('DO_DS_LIST_REFRESH', async (event: IpcMainEvent) => {
  try {
    await getDatasets().then((datasetList: DatasetInfo[]) => {
      process.env.dest_dataset = undefined;
      process.env.files_loaded = undefined;
      mainWindow.webContents.send('DO_DS_SELECT', datasetList);
    });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    alert(errMsg);
  }
})

ipcMain.on('DO_FILE_EXCLUDE', (event: IpcMainEvent, file: FileInfo) => {
  event.reply('DO_FILE_CLEAR', file);
})

ipcMain.on('DO_CLEAR_SELECTED', (event: IpcMainEvent) => {
  event.reply('DO_LIST_CLEAR', '');
})

ipcMain.on('DO_FILE_SELECT', (event: IpcMainEvent) => {
    dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'], buttonLabel: "Select"
    }).then(async result => {
      if (result.filePaths.length > ( process.env.files_loaded ? (MAXFILES - Number(process.env.files_loaded.valueOf())) : MAXFILES )) { 
        alert("Files limit reached. Please, select less files");
        event.reply('FILE_SELECT_FAILED', '');
        return
      };
      let fileInfoList: FileInfo[] = [];
      for (const file of result.filePaths) {
        if (fs.lstatSync(file).isDirectory()) {
          alert("Please, select only files");
          event.reply('FILE_SELECT_FAILED', '');
          return
        } else {
          fileInfoList.push(getFileInfo(file, fileInfoList.length));
        }
      }
      if (fileInfoList.length) {
        event.reply('FILE_SELECT_DONE', fileInfoList);
      } else {
        event.reply('FILE_SELECT_FAILED', '');
      }
    }).catch (error => {
      const errMsg = error instanceof Error ? error.message : String(error);
      alert(errMsg);
      event.reply('FILE_SELECT_FAILED', '');
    });
})

ipcMain.on('DO_FOLDER_SELECT', (event: IpcMainEvent) => {
    dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'], buttonLabel: "Select"
    }).then(async result => {
      if (result.filePaths.length ) {
        let fileList: string[] = [];
        for (const filePath of result.filePaths) {
          for (const files of getFileList(filePath)) {
            fileList = fileList.concat(files);
          }
        }
        if ( fileList.length > ( process.env.files_loaded ? (MAXFILES - Number(process.env.files_loaded.valueOf())) : MAXFILES ) ) { 
          alert("Files limit reached. Please, select less files");
          event.reply('FOLDER_SELECT_FAILED', '');
          return;
        }
        if ( fileList.length === 0 ) { 
          alert("Please, select a non-empty folder");
          event.reply('FOLDER_SELECT_FAILED', '');
          return;
        }  

        let fileInfoList: FileInfo[] = [];
        const currentBasePath = path.basename(result.filePaths[0]);

        for (const file of fileList) {
          let uploadPath = path.dirname(path.relative(result.filePaths[0], file));
          uploadPath = path.join(currentBasePath, uploadPath);
          fileInfoList.push(getFileInfo(file, fileInfoList.length, uploadPath));
        }
        if ( fileInfoList.length ) { 
          event.reply('FOLDER_SELECT_DONE', fileInfoList);
        }
      } else {
        event.reply('FOLDER_SELECT_FAILED', '');
      }
    }).catch (error => {
      alert(error.message);
      event.reply('FOLDER_SELECT_FAILED', '');
    });
})

ipcMain.on('DO_UPLOAD', async (event: IpcMainEvent, fileInfoList: FileInfo[]) => {  
  if (!fileInfoList.length) {
    alert('Nothing selected to Upload');
  } else if (!process.env.dest_dataset) {
    alert('No destination Dataset selected');
  } else if (fileInfoList.length > ( MAXFILES - Number((process.env.files_loaded || '0').valueOf()) ) ) {
    alert('Files number limit for this Dataset exceeded');
  } else {
    try {
      await transferFiles(event, process.env.dest_dataset, fileInfoList).then((result: Record<string, unknown>) => {
        event.reply('UPLOAD_DONE', result, process.env.dv_base_uri);
      }).catch(error => {
        throw error;
      })
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      alert(errMsg);
      event.reply('UPLOAD_FAILED', errMsg);
    }
  }
});

ipcMain.on('DO_ABORT', (event: IpcMainEvent) => {
  try {
    upload_controller.setAbort.subscribe();
    event.reply('DO_LIST_CLEAR', '');
  } catch (error) {
    alert('Upload aborted');
    event.reply('UPLOAD_FAILED', '');
  }
});

const transferFiles = (event: IpcMainEvent, persistentId: string, files: FileInfo[]) => {
  return new Promise<Record<string, unknown>>(
    async (
      resolve: (values: Record<string, unknown>) => void,
      reject: (error: Error) => void
    ) => {
      try {
        await upload_controller.filesTransfer(event, persistentId, files).then((result: Record<string, unknown>) => {
          process.env.files_loaded = (Number(process.env.files_loaded) + Number(result.numFilesUploaded)).toString();
          resolve(result);
        }).catch(error => {
          reject(error);
        })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        reject(new Error(errMsg));
      }
    }
  )
}

const doConnection = () => {
  return new Promise<UserInfo>(
    async (
      resolve: (values: UserInfo) => void,
      reject: (error: Error) => void
    ) => {
      try {
        await connectToRepository().then((user: UserInfo) => {
          resolve(user);
        }).catch(error => {
          reject(error);
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        reject(new Error(errMsg));
      }
    }
  )
};

const getDatasets = () => {
  return new Promise<DatasetInfo[]>(
    async (
      resolve: (values: DatasetInfo[]) => void,
      reject: (error: Error) => void
    ) => {
      try {
        await getUserDatasets().then((datasetList) => {
          resolve(datasetList);
         }).catch(error => {
          reject(error);
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        reject(new Error(errMsg));
      }
    }
  )
}

const getFileList = (path: string) => {
  let tree: string[] = [];
  const items = fs.readdirSync(path, { withFileTypes: true });

  for (const item of items) {
    if (item.isDirectory()) {
      tree = [...tree, ...getFileList(`${path}/${item.name}`)];
    } else {
      tree.push(`${path}/${item.name}`);
    }
  }

  return tree;
};

const getFileInfo = (file: string, id: number, uploadPath?: string): FileInfo => {
  var stats = fs.statSync(file);
  return new FileInfo(
    id,
    path.basename(file),
    file,
    uploadPath ? uploadPath : '',
    stats["size"],
    (mime.lookup(file) ? mime.lookup(file) : 'application/octet-stream').toString(),
    new Date(stats.mtime)
  );
};


