import React from 'react'
import {afterEach,it,expect} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {ToastProvider,useToast} from '@/components/ui/ToastProvider'
afterEach(cleanup)
function Fixture(){
 const {toast}=useToast()
 return <dialog open data-testid="modal"><button onClick={()=>toast({title:"Copied",durationMs:0})}>Copy key</button><button onClick={e=>e.currentTarget.closest('dialog')?.removeAttribute('open')}>Close dialog</button></dialog>
}
it('copy toast lives inside active native modal, moves back when modal closes',async()=>{
 render(<ToastProvider><Fixture/></ToastProvider>)
 fireEvent.click(screen.getByText('Copy key'))
 const toast=await screen.findByText('Copied')
 expect(toast.closest('dialog')).toBe(screen.getByTestId('modal'))
 fireEvent.click(screen.getByText('Close dialog'))
 await waitFor(()=>expect(screen.getByText('Copied').closest('dialog')).toBeNull())
 expect(screen.getAllByText('Copied').length).toBe(1)
})
