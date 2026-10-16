import React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import App from './App';
import {UnsavedChangesProvider} from './UnsavedChanges';
import './styles.css';
import './workbench.css';

const router=createBrowserRouter([{path:'*',errorElement:<main className="account-screen"><section className="account-card"><h1>页面暂时无法显示</h1><p>请返回报价记录重试。如果仍无法打开，请联系管理员。</p><a className="btn primary" href="/quotes">返回报价记录</a></section></main>,element:<UnsavedChangesProvider><App/></UnsavedChangesProvider>}]);
createRoot(document.getElementById('root')!).render(<React.StrictMode><RouterProvider router={router}/></React.StrictMode>);
