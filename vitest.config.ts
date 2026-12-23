import {defineConfig} from 'vitest/config'
import {resolve} from 'node:path'
export default defineConfig({resolve:{alias:[
 {find:'@/lib',replacement:resolve(__dirname,'src/lib')},
 {find:'@/components',replacement:resolve(__dirname,'src/components')},
 {find:'@/data',replacement:resolve(__dirname,'src/data')},
 {find:'@',replacement:resolve(__dirname,'.')},
]},test:{environment:'jsdom',include:['tests/ui/**/*.test.tsx'],testTimeout:45000,hookTimeout:10000}})
