import { JSDOM } from 'jsdom'
import { testDOMFragments } from '../../test/dom/fragments.js'

testDOMFragments(new JSDOM().window.document)
