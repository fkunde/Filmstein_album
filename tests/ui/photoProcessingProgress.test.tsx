import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import PhotoProcessingProgress from '@/components/PhotoProcessingProgress';
import { LanguageProvider } from '@/i18n/client';
import messages from '../../i18n/zh.json';
const p=(id:string,processingState?:string)=>({id,processingState,projectId:'a'});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()});
it('shows localized pending count without network; updates estimate and hides stale ETA',()=>{
 let now=0; vi.spyOn(Date,'now').mockImplementation(()=>now);
 const fetchSpy=vi.fn();vi.stubGlobal('fetch',fetchSpy);
 const view=(photos: ReturnType<typeof p>[], paused=false)=><LanguageProvider locale="zh" preference="zh" messages={messages}><PhotoProcessingProgress projectId="a" photos={photos} paused={paused}/></LanguageProvider>;
 const {rerender}=render(view([p('1','uploaded'),p('2','processing'),p('3','uploaded')]));
 expect(screen.getByText('处理中 3 张')).toBeTruthy();expect(screen.queryByRole('progressbar')).toBeNull();expect(screen.getByText(/计算剩余时间中/)).toBeTruthy();
 now=10_000;rerender(view([p('1'),p('2'),p('3','processing')]));
 expect(screen.getByText('处理中 1 张')).toBeTruthy();expect(screen.getByText(/预计还需 1 分钟/)).toBeTruthy();
 rerender(view([p('1'),p('2'),p('3','processing')],true));expect(screen.queryByText(/预计还需/)).toBeNull();
 rerender(view([p('1'),p('2'),p('3')]));expect(screen.queryByRole('status')).toBeNull();expect(fetchSpy).not.toHaveBeenCalled();
});
