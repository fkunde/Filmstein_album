import React from 'react'
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import PhotoDownloads from '../../src/components/PhotoDownloads'
import type {Photo,PhotoSize} from '../../src/data/mockData'
const hd={width:4000,height:2000,bytes:1024*1024}
const photo=(full:PhotoSize):Photo=>({
 id:'fixture', sizes:{display:hd,full,source:full}, originalUrl:'original.jpg',retouchedOriginalUrl:'edit.jpg',
} as Photo)
afterEach(cleanup)
it('client has HD only at or below both limits; above either limit adds Large',()=>{
 const download=vi.fn(async()=>{})
 const {rerender}=render(<PhotoDownloads client photo={photo({...hd,bytes:5*1024*1024})} download={download}/>)
 expect(screen.getByRole('button',{name:/Download HD/})).toBeTruthy()
 expect(screen.queryByRole('button',{name:/Download large image/})).toBeNull()
 rerender(<PhotoDownloads client photo={photo({...hd,bytes:5*1024*1024+1})} download={download}/>)
 fireEvent.click(screen.getByRole('button',{name:/Download large image/}))
 expect(download).toHaveBeenCalledWith('client-original')
 rerender(<PhotoDownloads client photo={photo({...hd,width:6000})} download={download}/>)
 expect(screen.getByRole('button',{name:/Download large image/})).toBeTruthy()
})
it('admin keeps camera original even without separate large edit',()=>{
 const download=vi.fn(async()=>{})
 render(<PhotoDownloads client={false} photo={photo(hd)} download={download}/>)
 expect(screen.getByRole('button',{name:/Download camera original/})).toBeTruthy()
 expect(screen.queryByRole('button',{name:/Download large edit/})).toBeNull()
})
